'use strict';

import Express from 'express';

import {
  creditsHandler,
  usageHandler,
  keysHandler,
  createKeyHandler,
  revokeKeyHandler,
  rotateKeyHandler,
  topupHandler,
  invoicesHandler
} from '../me.js';
import { requireKeyAuth } from './shared.js';

const router = Express.Router();

/* R2/D9: self-service reads for the authenticated org (never another org) */
router.get('/me/credits', requireKeyAuth, creditsHandler);
router.get('/me/usage', requireKeyAuth, usageHandler);
router.get('/me/keys', requireKeyAuth, keysHandler);
router.post('/me/keys', requireKeyAuth, createKeyHandler);
router.delete('/me/keys/:prefix', requireKeyAuth, revokeKeyHandler);
router.post('/me/keys/:prefix/rotate', requireKeyAuth, rotateKeyHandler);
router.post('/me/topup', requireKeyAuth, topupHandler);
router.get('/me/invoices', requireKeyAuth, invoicesHandler);

export default router;
