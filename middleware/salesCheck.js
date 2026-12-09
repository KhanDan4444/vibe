/**
 * Restricts a route to the Sales role.
 */

const { isSales } = require('../utils/roles');

function salesCheck(req, res, next) {
  if (req.user && isSales(req.user.role)) {
    return next();
  }
  return res.status(403).json({ error: 'Access denied. Sales accounts only.' });
}

module.exports = salesCheck;
