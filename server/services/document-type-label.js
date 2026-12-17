const regions=require('../../miniprogram/shared/domain/regions');
const types={national_id:'身份证',passport:'护照',travel_permit:'通行证',residence_permit:'居留证',driving_licence:'驾驶证',other:'其他证件'};
function documentTypeLabel(code){const [type,region]=String(code||'').split(':');return (regions.find(r=>r.code===region)?.name||region||'')+(types[type]||'其他证件');}
module.exports={documentTypeLabel};
