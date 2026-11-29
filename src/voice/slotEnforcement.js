// src/voice/slotEnforcement.js

const {temporalSlotValid,isTemporalSlot}=require("./temporalSlotPolicy");
const callerNumberPolicy = require("./callerNumberPolicy");
const { getBusinessSlotProfile } = require("./businessSlotProfiles");

function isMeaningful(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string" && !value.trim()) return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

function normalizePhoneDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function isPhoneComplete(value) {
  return callerNumberPolicy.isComplete(value);
}

function getSlotValue(slots, key) {
  return slots?.[key];
}

function isSlotFilled(slotName, slots) {
  const value = getSlotValue(slots, slotName);

  if (slotName === "phone") {
    return isPhoneComplete(value);
  }

  return isMeaningful(value) && (!isTemporalSlot(slotName) || temporalSlotValid(slotName,value));
}

function getMissingRequiredSlots(businessType, slots) {
  const profile = businessType && typeof businessType === "object" ? businessType : getBusinessSlotProfile(businessType);
  return profile.required.filter((slotName) => !isSlotFilled(slotName, slots || {}));
}

function getNextMissingRequiredSlot(businessType, slots) {
  const missing = getMissingRequiredSlots(businessType, slots);
  return missing.length ? missing[0] : null;
}

function canConfirmNow(businessType, slots) {
  return getMissingRequiredSlots(businessType, slots).length === 0;
}

function getNextSlotQuestion(businessType, slotName) {
  const profile = businessType && typeof businessType === "object" ? businessType : getBusinessSlotProfile(businessType);
  return profile.slotQuestions?.[slotName] || "Could you share that detail with me?";
}

function mergeExtractedSlots(existingSlots = {}, extractedSlots = {}) {
  const merged = { ...existingSlots };

  for (const [key, value] of Object.entries(extractedSlots || {})) {
    if (!isMeaningful(value)) continue;

    if (key === "phone") {
      if (callerNumberPolicy.isComplete(value)) merged.phone = callerNumberPolicy.toStoredForm(value);
      continue;
    }

    merged[key] = value;
  }

  return merged;
}

module.exports = {
  normalizePhoneDigits,
  isPhoneComplete,
  isSlotFilled,
  getMissingRequiredSlots,
  getNextMissingRequiredSlot,
  canConfirmNow,
  getNextSlotQuestion,
  mergeExtractedSlots,
};