// Route admin (DESIGN 7.1). requireRole đọc lại role từ DB (cache 30 giây), không chỉ tin JWT (5.3).
const express = require('express');
const { requireAuth, requireRole } = require('../middlewares/auth');
const makeAdminController = require('../controllers/adminController');

module.exports = (ctx) => {
  const router = express.Router();
  const c = makeAdminController(ctx);
  router.use(requireAuth, requireRole('admin'));

  router.get('/reviews', c.listReviews);
  router.post('/reviews/rerun', c.rerun); // trước /reviews/:id để "rerun" không bị hiểu là id
  router.get('/reviews/:id', c.getReview);
  router.post('/reviews/:id/claim', c.claim);
  router.delete('/reviews/:id/claim', c.release);
  router.post('/reviews/:id/decision', c.decide);

  router.get('/messages', c.listMessages);
  router.get('/messages/:id', c.getMessage);
  router.get('/postchecks', c.listPostchecks);
  router.post('/postchecks/:id/resolve', c.resolvePostcheck);

  router.get('/rules', c.listRules);
  router.post('/rules', c.createRule);
  router.post('/rules/test', c.testRules);
  router.patch('/rules/:id', c.updateRule);
  router.delete('/rules/:id', c.deleteRule);
  router.get('/hashes', c.listHashes);
  router.patch('/hashes/:sha256', c.updateHash);

  router.get('/stats', c.stats);
  router.get('/config', c.config);
  return router;
};
