'use strict';

import Express from 'express';
import { query } from 'express-validator';

import { buildHealthReport } from '../health.js';
import { handleValidationErrors } from './shared.js';

const router = Express.Router();

/* C5: upstream health snapshot — instant by default, ?probe=true does a live upstream fetch */
router.get('/health',
  query('probe').optional().isBoolean().withMessage('probe must be a boolean'),
  handleValidationErrors,
  function (req, res, next) {
    buildHealthReport({ probe: req.query.probe === 'true' })
      .then(report => res.json(report))
      .catch(next);
  });

export default router;
