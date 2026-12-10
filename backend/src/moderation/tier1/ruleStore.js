// Giữ trie đã biên dịch trong RAM của worker; so rules_meta.version mỗi 10 giây và biên dịch lại khi đổi
// (DESIGN 6.7). Đổi rule có hiệu lực với tin tiếp theo, không cần restart worker.
const KeywordRule = require('../../models/KeywordRule');
const { compileRules } = require('./keywordMatcher');
const ruleService = require('../../services/ruleService');
const logger = require('../../utils/logger');

const createRuleStore = ({ pollMs = 10000, autoSeed = true } = {}) => {
  let compiled = compileRules([], 0);
  let loadedVersion = null;
  let timer = null;

  const refresh = async ({ force = false } = {}) => {
    const version = (await ruleService.getRulesVersion()) ?? 0;
    if (!force && version === loadedVersion) return compiled;
    const docs = await KeywordRule.find({ enabled: true })
      .select('phrase tokens unaccentedTokens list category matchUnaccented')
      .lean();
    compiled = compileRules(docs, version);
    loadedVersion = version;
    logger.info({ rulesVersion: version, rules: compiled.count }, 'Đã nạp rule tầng 1');
    return compiled;
  };

  const start = async () => {
    if (autoSeed && (await ruleService.seedIfFirstRun())) logger.info('Lần chạy đầu: đã nạp bộ rule ban đầu');
    await refresh({ force: true });
    timer = setInterval(() => {
      refresh().catch((error) => logger.warn({ err: error.message }, 'Không nạp lại được rule, giữ bản cũ'));
    }, pollMs);
    timer.unref();
  };

  const stop = () => clearInterval(timer);

  return { start, stop, refresh, get: () => compiled };
};

module.exports = { createRuleStore };
