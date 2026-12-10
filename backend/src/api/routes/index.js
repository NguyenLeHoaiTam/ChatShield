// Gom route. Mọi route trừ /auth/* và /health đều cần Authorization: Bearer (DESIGN 7.1).
const express = require('express');
const { requireAuth } = require('../middlewares/auth');
const makeAuthController = require('../controllers/authController');
const userController = require('../controllers/userController');
const conversationController = require('../controllers/conversationController');
const makeMediaController = require('../controllers/mediaController');
const adminRoutes = require('./admin');
const deviceController = require('../controllers/deviceController');

module.exports = (ctx) => {
  const router = express.Router();
  const auth = makeAuthController(ctx);
  const media = makeMediaController(ctx);

  router.post('/auth/register', auth.register);
  router.post('/auth/login', auth.login);
  router.post('/auth/refresh', auth.refresh);
  router.post('/auth/logout', auth.logout);
  router.get('/auth/me', requireAuth, auth.me);

  router.get('/users', requireAuth, userController.search);

  router.post('/conversations/direct', requireAuth, conversationController.createDirect);
  router.get('/conversations', requireAuth, conversationController.list);
  router.get('/conversations/:id', requireAuth, conversationController.getOne);
  router.get('/conversations/:id/messages', requireAuth, conversationController.getMessages);

  router.post('/media/presign', requireAuth, media.presign);
  router.get('/messages/:id/media', requireAuth, media.getMedia);

  router.get('/devices/vapid-public-key', deviceController.getPublicKey);
  router.post('/devices', requireAuth, deviceController.registerDevice);
  router.delete('/devices', requireAuth, deviceController.unregisterDevice);

  router.use('/admin', adminRoutes(ctx));

  return router;
};
