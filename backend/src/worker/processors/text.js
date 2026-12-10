// mod-text: job 'text' = kiểm duyệt một tin (kể cả lượt recheck, primaryOnly); job 'postcheck' = hậu kiểm (9.4.4)
const { moderationProcessor } = require('./common');
const { moderateText } = require('../../moderation/pipeline/text');
const postcheck = require('./postcheck');

const moderate = moderationProcessor(moderateText);

module.exports = (ctx, job, token) => (job.name === 'postcheck' ? postcheck(ctx, job) : moderate(ctx, job, token));
