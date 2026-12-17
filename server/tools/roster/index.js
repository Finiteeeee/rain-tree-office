const { validateFiles, validateRecordCount } = require('../../../miniprogram/shared/domain/upload');
const { customerEligibility } = require('../../../miniprogram/shared/domain/identity');
module.exports = { id: 'roster', validateFiles, validateRecordCount, customerEligibility };
