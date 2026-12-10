// mod-image: sniff → SHA-256 / MediaHash → sharp → provider chính → dự phòng → decide (DESIGN 9.1, 9.3).
const { moderationProcessor } = require('./common');
const { moderateImage } = require('../../moderation/pipeline/image');

module.exports = moderationProcessor(moderateImage);
