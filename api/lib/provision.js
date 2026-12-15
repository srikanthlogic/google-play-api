'use strict';

import crypto from 'node:crypto';

import { getStore } from './store/index.js';
import { grantCredits } from './ledger.js';
import { getPlan } from './plans.js';
import { isoWeekLabel, requestIdForWeek } from './refill.js';
import logger from './logger.js';

/**
 * Just-in-time org provisioning for WorkOS users (SaaS milestone §2).
 *
 * Runs at first dashboard login (not on the user.created webhook) so the
 * real client IP is available for signup-farm caps. Idempotent: a WorkOS
 * user maps to exactly one org forever (unique org_members row), and the
 * first weekly grant uses the refill's request_id, so provisioning and the
 * scheduler can never double-grant the first week.
 */

export class ProvisionCapError extends Error {
  constructor(ipHash, kind = 'network', domainHash = null) {
    super(kind === 'domain'
      ? 'signup provisioning cap exceeded for this email domain today'
      : 'signup provisioning cap exceeded for this network today');
    this.code = 'SIGNUP_CAP_EXCEEDED';
    this.status = 429;
    this.ipHash = ipHash;
    this.kind = kind;
    this.domainHash = domainHash;
  }
}

function positiveCap(raw, fallback) {
  const parsed = parseInt(raw || '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function signupIpDailyCap(env = process.env) {
  return positiveCap(env.SIGNUP_IP_DAILY_CAP, 5);
}

export function signupDomainDailyCap(env = process.env) {
  return positiveCap(env.SIGNUP_DOMAIN_DAILY_CAP, 10);
}

export function keyCreateDailyCap(env = process.env) {
  return positiveCap(env.KEY_CREATE_DAILY_CAP, 10);
}

/** Hash the email domain with the same salt as ipHash; raw addresses never leave the request. */
export function domainHashForEmail(email) {
  const text = String(email || '').trim().toLowerCase();
  const at = text.lastIndexOf('@');
  if (at < 0 || at === text.length - 1) return null;
  const domain = text.slice(at + 1);
  const salt = process.env.GPLAY_IP_SALT || 'gplay-anon-v1';
  return 'domain:' + crypto.createHmac('sha256', salt).update(domain).digest('hex').slice(0, 24);
}

function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

async function assertUnderCap(store, ipHash, domainKey = null) {
  if (ipHash) {
    const row = await store.one(
      'SELECT count FROM provision_daily WHERE ip_hash = ? AND day = ?',
      [ipHash, todayUtc()]
    );
    if (row && Number(row.count) >= signupIpDailyCap()) {
      throw new ProvisionCapError(ipHash, 'network');
    }
  }
  if (domainKey) {
    const row = await store.one(
      'SELECT count FROM provision_daily WHERE ip_hash = ? AND day = ?',
      [domainKey, todayUtc()]
    );
    if (row && Number(row.count) >= signupDomainDailyCap()) {
      throw new ProvisionCapError(ipHash, 'domain', domainKey);
    }
  }
}

async function recordProvision(store, ipHash, domainKey = null) {
  for (const key of [ipHash, domainKey]) {
    if (!key) continue;
    await store.exec(
      `INSERT INTO provision_daily (ip_hash, day, count) VALUES (?, ?, 1)
       ON CONFLICT (ip_hash, day) DO UPDATE SET count = provision_daily.count + 1`,
      [key, todayUtc()]
    );
  }
}

async function auditCapRefusal(store, { ipHash, domainHash, kind }) {
  try {
    await store.exec(
      `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
       VALUES (NULL, NULL, 'system', 'signup.cap_refused', ?, ?::jsonb)`,
      [kind, JSON.stringify({ ipHash, domainHash, kind, day: todayUtc() })]
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'could not audit signup cap refusal');
  }
}

/**
 * Resolve (or create) the org for a WorkOS user.
 * @returns {{ orgId: string, plan: string, created: boolean }}
 */
export async function provisionOrgForWorkosUser({ workosUserId, workosOrgId = null, ipHash = null, email = null }) {
  const store = getStore();
  if (!store) throw new Error('storage is disabled');
  if (!workosUserId) throw new Error('workosUserId is required');

  const existing = await store.one(
    'SELECT org_id FROM org_members WHERE workos_user_id = ?',
    [workosUserId]
  );
  if (existing) {
    const org = await store.one('SELECT plan FROM orgs WHERE id = ?', [existing.org_id]);
    return { orgId: existing.org_id, plan: org?.plan || 'free', created: false };
  }

  const domainKey = domainHashForEmail(email);
  const name = `user-${crypto.randomUUID().slice(0, 8)}`;
  const orgId = `org_${crypto.randomUUID()}`;
  let created;
  try {
    created = await store.tx(async () => {
      // Serialize concurrent first logins for this network/domain so the cap
      // check and increment are atomic across requests and machines.
      for (const key of [`signup-ip:${ipHash || ''}`, domainKey ? `signup-domain:${domainKey}` : null]) {
        if (key) await store.exec('SELECT pg_advisory_xact_lock(hashtext(?))', [key]);
      }
      // Re-check inside the tx: a concurrent first login may have won the race.
      const raced = await store.one(
        'SELECT org_id FROM org_members WHERE workos_user_id = ?',
        [workosUserId]
      );
      if (raced) return false;

      await assertUnderCap(store, ipHash, domainKey);
      await store.exec(
        'INSERT INTO orgs (id, name, plan, workos_org_id) VALUES (?, ?, ?, ?)',
        [orgId, name, 'free', workosOrgId]
      );
      await store.exec(
        'INSERT INTO org_members (workos_user_id, org_id, role) VALUES (?, ?, ?)',
        [workosUserId, orgId, 'owner']
      );
      await recordProvision(store, ipHash, domainKey);
      return true;
    });
  } catch (err) {
    if (err instanceof ProvisionCapError) {
      await auditCapRefusal(store, { ipHash, domainHash: domainKey, kind: err.kind });
    }
    throw err;
  }

  if (!created) {
    const raced = await store.one(
      'SELECT org_id FROM org_members WHERE workos_user_id = ?',
      [workosUserId]
    );
    const org = await store.one('SELECT plan FROM orgs WHERE id = ?', [raced.org_id]);
    return { orgId: raced.org_id, plan: org?.plan || 'free', created: false };
  }

  // First weekly allowance, through the refill's idempotency key.
  const week = isoWeekLabel();
  await grantCredits({
    orgId,
    credits: getPlan('free').weeklyCredits,
    note: `first weekly allowance for ${week} (signup)`,
    requestId: requestIdForWeek(orgId, week)
  });
  await store.exec(
    `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
     VALUES (?, NULL, 'system', 'org.provisioned', ?, ?::jsonb)`,
    [orgId, workosUserId, JSON.stringify({ workosOrgId, week })]
  );
  logger.info({ orgId, workosUserId }, 'org provisioned for WorkOS user');
  return { orgId, plan: 'free', created: true };
}

/** Suspend every key of the org a WorkOS user belongs to (account deleted). */
export async function suspendOrgKeysForWorkosUser(workosUserId, actor = 'system') {
  const store = getStore();
  if (!store) return null;
  const member = await store.one(
    'SELECT org_id FROM org_members WHERE workos_user_id = ?',
    [workosUserId]
  );
  if (!member) return null;

  await store.tx(async () => {
    await store.exec(
      'UPDATE api_keys SET status = \'suspended\' WHERE org_id = ? AND status = \'active\'',
      [member.org_id]
    );
    await store.exec(
      `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
       VALUES (?, NULL, ?, 'workos.user_deleted_suspend', ?, NULL)`,
      [member.org_id, actor, workosUserId]
    );
  });
  return member.org_id;
}

/**
 * Remove a membership mapping; suspends keys when the last member leaves.
 * @returns {string|null} the org id affected
 */
export async function removeWorkosMembership(workosUserId) {
  const store = getStore();
  if (!store) return null;
  const member = await store.one(
    'SELECT org_id FROM org_members WHERE workos_user_id = ?',
    [workosUserId]
  );
  if (!member) return null;

  return store.tx(async () => {
    await store.exec('DELETE FROM org_members WHERE workos_user_id = ?', [workosUserId]);
    const remaining = await store.one(
      'SELECT COUNT(*) AS n FROM org_members WHERE org_id = ?',
      [member.org_id]
    );
    if (Number(remaining.n) === 0) {
      await store.exec(
        'UPDATE api_keys SET status = \'suspended\' WHERE org_id = ? AND status = \'active\'',
        [member.org_id]
      );
      await store.exec(
        `INSERT INTO audit_events (org_id, key_id, actor, action, target, meta)
         VALUES (?, NULL, 'system', 'workos.membership_removed_suspend', ?, NULL)`,
        [member.org_id, workosUserId]
      );
    }
    return member.org_id;
  });
}

export default provisionOrgForWorkosUser;
