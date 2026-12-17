const {normalizeDocumentNumber}=require('../../miniprogram/shared/domain/identity');
const DEFAULT_ID_TYPE='national_id:TW';
// National ID letter conversion, including I/O/W/X/Y/Z's non-alphabetical codes.
const LETTER_CODES=[10,11,12,13,14,15,16,17,34,18,19,20,21,22,35,23,24,25,26,27,28,29,32,30,31,33];
function validateTaiwanId(value){
 const number=normalizeDocumentNumber(value);
 if(!/^[A-Z][12]\d{8}$/.test(number))return {ok:false,reason:'TW_ID_FORMAT_REVIEW'};
 const code=LETTER_CODES[number.charCodeAt(0)-65];
 let sum=Math.floor(code/10)+(code%10)*9;
 for(let i=1;i<=8;i++)sum+=Number(number[i])*(9-i);
 sum+=Number(number[9]);
 return sum%10===0?{ok:true}:{ok:false,reason:'TW_ID_CHECKSUM_REVIEW'};
}
function defaultDocumentType(sheet,mapping=sheet.mapping){
 const label=sheet.headers.find(h=>h.column===mapping?.documentNumber)?.label||'';
 // Never turn a clearly labelled passport column into a national ID column.
 if(/护照|護照|passport/i.test(label)&&!/身份证|身份證|身分证|身分證/.test(label))return 'passport:TW';
 if(/大陆|大陸|中国居民|中國居民/.test(label))return 'national_id:CN';
 return DEFAULT_ID_TYPE;
}
module.exports={DEFAULT_ID_TYPE,validateTaiwanId,defaultDocumentType};
