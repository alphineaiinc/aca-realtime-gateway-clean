"use strict";
// Reject demonstrably impossible explicit values; never infer a timezone,
// convert relative dates, or claim authoritative appointment availability.
function validClock(h,m,s,meridiem){
 return Number.isInteger(h)&&h>=(meridiem?1:0)&&h<=(meridiem?12:23)&&m>=0&&m<=59&&s>=0&&s<=59;
}
function validCalendar(y,m,d){
 if(m<1||m>12||d<1)return false;
 const leap=y===null||y%4===0&&(y%100!==0||y%400===0);
 return d<=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
}
const months="january february march april may june july august september october november december".split(" ");
function monthIndex(s){return months.findIndex(m=>m===s||m.slice(0,3)===s)+1;}
function temporalSlotValid(slot,value){
 if(typeof value!=="string"&&typeof value!=="number")return false;
 const v=String(value).trim().toLowerCase();if(!v)return false;
 const key=String(slot).toLowerCase();
 if(/(?:^|_)(?:timezone|time_zone)(?:$|_)/.test(key)){
  try{new Intl.DateTimeFormat("en",{timeZone:String(value).trim()});return true;}catch{return false;}
 }
 if(/(?:date|day)/.test(key)){
  let x=v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(x)return validCalendar(+x[1],+x[2],+x[3]);
  if (/^\d{1,2}[\/.\-]\d{1,2}(?:[\/.\-]\d{2,4})?$/.test(v)) return false;
  x=v.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)(?:\s+(\d{4}))?$/);
  if(x&&monthIndex(x[2]))return validCalendar(x[3]?+x[3]:null,monthIndex(x[2]),+x[1]);
  x=v.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/);
  if(x&&monthIndex(x[1]))return validCalendar(x[3]?+x[3]:null,monthIndex(x[1]),+x[2]);
 }
 if(/time/.test(key)){
  if(/^(?:am|pm|a\.m\.|p\.m\.)$/.test(v))return false;
  const x=v.match(/^(\d{1,2})(?:\s*:\s*(\d{1,2})(?::(\d{1,2}))?)?\s*(am|pm|a\.m\.|p\.m\.)?$/);
  if(x)return validClock(+x[1],+(x[2]||0),+(x[3]||0),x[4]);
 }
 return true;
}
function isTemporalSlot(slot){
 return /(?:^|_)(?:date|day|time|timezone|time_zone)(?:$|_)/i.test(slot);
}
module.exports={temporalSlotValid,isTemporalSlot};
