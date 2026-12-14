'use strict';

import Express from 'express';
import { query } from 'express-validator';

import { MAX_PAGE_SIZE, MAX_LIST_RESULTS } from '../constants.js';
import { cleanUrls } from '../urlUtils.js';
import { validateAppList, validateStringArray } from '../schemas.js';
import gplay from '../gplayClient.js';
import {
  handleValidationErrors,
  toList,
  listPage,
  paginateList
} from './shared.js';

const router = Express.Router();

/* List of apps by category and collection */
router.get('/lists/',
  query('category').notEmpty().withMessage('category parameter is required'),
  query('collection').notEmpty().withMessage('collection parameter is required'),
  query('num').optional().isInt({ min: 1, max: MAX_PAGE_SIZE }).withMessage(`num must be between 1 and ${MAX_PAGE_SIZE}`),
  query('start').optional().isInt({ min: 0 }).withMessage('start must be a non-negative integer'),
  query('fullDetail').optional().isIn(['true', 'false']).withMessage('fullDetail must be true or false'),
  handleValidationErrors,
  function (req, res, next) {
    const { num, start } = listPage(req);
    const opts = Object.assign({ term: req.query.q, country: req.query.country }, req.query);

    opts.num = Math.min(start + num, MAX_LIST_RESULTS);
    // fullDetail (#280): the spread above copies the raw query string; the
    // scraper list() schema declares a boolean, so convert (H4 typed rule)
    // and drop the key entirely unless explicitly true.
    if (opts.fullDetail === 'true') opts.fullDetail = true;
    else delete opts.fullDetail;

    gplay.list(opts)
      .then((apps) => apps.slice(start, start + num))
      .then((apps) => apps.map(cleanUrls(req)))
      .then(toList)
      .then(d => validateAppList(d, '/lists/'))
      .then(paginateList(req, '/lists/', num, start))
      .then(res.json.bind(res))
      .catch(next);
  });

/* Category list */
router.get('/categories/', async (req, res, next) => {
  try {
    res.json(validateStringArray(Object.keys(gplay.category)));
  } catch (error) {
    next(error); // Pass the error to Express's error-handling middleware
  }
});

/* Collection list */
router.get('/collections/', async (req, res, next) => {
  try {
    res.json(validateStringArray(Object.keys(gplay.collection)));
  } catch (error) {
    next(error); // Pass the error to Express's error-handling middleware
  }
});

export default router;
