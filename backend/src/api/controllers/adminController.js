// /admin/* (DESIGN 7.1, 16). Mọi route đã qua requireAuth + requireRole('admin') (routes/admin.js).
const reviews = require('../../services/adminReviewService');
const catalog = require('../../services/adminCatalogService');
const { getStats } = require('../../services/adminStatsService');

module.exports = (ctx) => ({
  // hàng chờ + quyết định
  listReviews: async (req, res) => res.json(await reviews.listReviews(req.query)),
  getReview: async (req, res) => res.json(await reviews.getDetail(req.params.id)),
  claim: async (req, res) => res.json({ claim: await reviews.claimReview(ctx, req.user.id, req.params.id) }),
  release: async (req, res) => res.json(await reviews.releaseClaim(ctx, req.user.id, req.params.id)),
  decide: async (req, res) => res.json(await reviews.decideReview(ctx, req.user.id, req.params.id, req.body ?? {})),
  rerun: async (req, res) => res.status(202).json(await reviews.rerun(ctx)),

  // tra cứu, hậu kiểm
  listMessages: async (req, res) => res.json(await reviews.listMessages(req.query)),
  getMessage: async (req, res) => res.json(await reviews.getDetail(req.params.id)),
  listPostchecks: async (req, res) => res.json(await reviews.listPostchecks(req.query)),
  resolvePostcheck: async (req, res) => res.json(await reviews.resolvePostcheck(ctx, req.user.id, req.params.id, req.body ?? {})),

  // danh sách tầng 1
  listRules: async (req, res) => res.json(await catalog.listRules(req.query)),
  createRule: async (req, res) => res.status(201).json(await catalog.createRule(req.user.id, req.body ?? {})),
  updateRule: async (req, res) => res.json(await catalog.updateRule(req.params.id, req.body ?? {})),
  deleteRule: async (req, res) => res.json(await catalog.deleteRule(req.params.id)),
  testRules: async (req, res) => res.json(await catalog.testRules(req.body ?? {})),
  listHashes: async (req, res) => res.json(await catalog.listHashes(req.query)),
  updateHash: async (req, res) => res.json(await catalog.updateHash(req.user.id, req.params.sha256, req.body ?? {})),

  // số liệu, cấu hình
  stats: async (req, res) => res.json(await getStats(ctx, req.query)),
  config: async (req, res) => res.json(catalog.getConfig()),
});
