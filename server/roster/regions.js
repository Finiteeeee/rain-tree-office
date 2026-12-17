// ISO 3166-1 alpha-2 identifiers; display names come from Node's ICU data.
const codes=('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ');
const names=new Intl.DisplayNames(['zh-CN'],{type:'region'});
const regions=[...['CN','HK','MO','TW'],...codes.filter(c=>!['CN','HK','MO','TW'].includes(c)).sort((a,b)=>names.of(a).localeCompare(names.of(b),'zh-CN'))].map(code=>({code,label:names.of(code)}));
function documentType(value,fixedType,issuer){
 const raw=String(value||'').trim();
 const kind=raw?{'身份证':'national_id','身分證':'national_id','身份證':'national_id','身分证':'national_id','居民身份证':'national_id','國民身分證':'national_id','护照':'passport','護照':'passport','其他':'other','其他证件':'other'}[raw]:fixedType.split(':')[0];
 const aliases={'中国':'CN','香港':'HK','澳门':'MO','台湾':'TW','台灣':'TW','臺灣':'TW','台湾地区':'TW','台灣地區':'TW','臺灣地區':'TW','美国':'US','英国':'GB'};
 const supplied=String(issuer||'').trim();const region=supplied?(aliases[supplied]||regions.find(r=>r.label===supplied||r.code===supplied.toUpperCase())?.code):fixedType.split(':')[1];
 return kind&&region?`${kind}:${region}`:raw||fixedType;
}
module.exports={regions,codes,documentType};
