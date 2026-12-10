const User = require('../../models/User');
const { escapeRegex } = require('../../utils/text');
const { toObjectId } = require('../../utils/objectId');

// GET /users?q= : tìm user để bắt đầu chat. Tối đa 20, không trả user bị cấm, không trả chính mình.
const search = async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 64) : '';
  if (!q) return res.json({ users: [] });
  const prefix = new RegExp(`^${escapeRegex(q)}`, 'i');
  const users = await User.find({
    _id: { $ne: toObjectId(req.user.id) },
    status: 'active',
    $or: [{ username: prefix }, { displayName: prefix }],
  })
    .select('username displayName')
    .limit(20)
    .lean();
  return res.json({ users });
};

module.exports = { search };
