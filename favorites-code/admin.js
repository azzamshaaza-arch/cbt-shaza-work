// Shaza: Security Monitor. Admins only: a student gets 403, no token gets 401.
const router = require('express').Router();
const c = require('../controllers/admin');
const { requireAuth, requireRole } = require('../middleware/auth');
router.use(requireAuth, requireRole('admin'));
router.get('/monitor', c.monitor);
router.get('/audit-logs', c.auditLogs);
module.exports = router;
