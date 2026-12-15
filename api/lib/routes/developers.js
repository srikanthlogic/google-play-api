'use strict';

import Express from 'express';
import qs from 'querystring';
import { param, query } from 'express-validator';

import { buildUrl, cleanUrls } from '../urlUtils.js';
import { validateDeveloperApps } from '../schemas.js';
import { iteratePage } from '../iterators.js';
import gplayScraper from '@mradex77/google-play-scraper';
import gplay from '../gplayClient.js';
import {
  rejectUnknownQueryParams,
  whitelistedQuery,
  handleValidationErrors
} from './shared.js';

const router = Express.Router();

/* B4: cursor-paginated developer apps iterator */
router.get('/developers/:devId/apps',
  param('devId').isString().trim().isLength({ min: 1 }).withMessage('devId is required'),
  query('pageSize').optional().isInt({ min: 1, max: 100 }).withMessage('pageSize must be between 1 and 100'),
  query('cursor').optional().isString().trim().matches(/^[A-Za-z0-9_-]+$/).withMessage('cursor must be a nextToken'),
  handleValidationErrors,
  function (req, res, next) {
    const params = {
      devId: req.params.devId,
      country: req.query.country,
      lang: req.query.lang,
      // developerIterator does not accept fullDetail upstream (stripped by
      // the scraper) — kept for parity with GraphQL developerApps (#280).
      fullDetail: req.query.fullDetail === 'true',
      pageSize: req.query.pageSize ? parseInt(req.query.pageSize, 10) : undefined
    };
    iteratePage(gplayScraper, 'developer', params, req.query.cursor || null)
      .then(({ results, nextToken }) =>
        res.json({ results: results.map(cleanUrls(req)), nextToken }))
      .catch(next);
  });

/* Apps by developer */
router.get('/developers/:devId/',
  param('devId').isString().trim().isLength({ min: 1 }).withMessage('devId is required'),
  query('fullDetail').optional().isIn(['true', 'false']).withMessage('fullDetail must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    if (!rejectUnknownQueryParams(req, res, ['num', 'country', 'lang', 'fullDetail'])) return;
    const opts = Object.assign(whitelistedQuery(req, ['country', 'lang']), {
      devId: req.params.devId,
      num: req.query.num ? parseInt(req.query.num, 10) : undefined
    });
    // fullDetail (#280): real boolean only (H4) — see routes/apps.js list.
    if (req.query.fullDetail === 'true') opts.fullDetail = true;

    gplay.developer(opts)
      .then((apps) => apps.map(cleanUrls(req)))
      .then((apps) => ({
        devId: req.params.devId,
        apps
      }))
      .then(d => validateDeveloperApps(d, '/developers/:devId/'))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Developer list (not supported) */
router.get('/developers/', (req, res) =>
  res.status(400).json({
    message: 'Please specify a developer id.',
    example: buildUrl(req, '/developers/' + qs.escape('Wikimedia Foundation'))
  }));

export default router;
