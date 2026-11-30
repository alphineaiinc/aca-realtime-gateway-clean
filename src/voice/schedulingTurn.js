"use strict";

const { prepareSchedulingRequest, dispatchSchedulingRequest, dispatchSchedulingReceipt } = require("./schedulingProvider");

const actions = {
  availability: "check availability",
  cancel: "cancel this booking",
  reschedule: "reschedule this booking",
  quote: "check availability and pricing",
  handoff: "send a request to staff",
};
const replies = {
  available: "The provider confirmed availability for those details. No booking was made.",
  unavailable: "The provider confirmed that those details are unavailable.",
  cancelled: "The provider confirmed the cancellation.",
  rescheduled: "The provider confirmed the rescheduling.",
  rejected: "The provider declined the change.",
  not_configured: "Scheduling is unavailable for this request.",
  unconfirmed: "I could not verify the provider's response. Say yes to retry the same request.",
};
const affirm = /^(yes|yes please|correct|that is correct|that's correct|okay|ok)[.!]?$/i;
const say = (replyText, replyType) => ({ shouldSpeak: true, replyText, replyType });
const price = ({ amount, currency }) => amount + " " + currency;

function offerConfirmation(session, request, prompt, staffFallback = false) {
  if (prompt.length > 260) {
    return say("Please give shorter details for this scheduling request.", "scheduling_collect");
  }
  session.schedulingTurn = { request, staffFallback };
  session.workflowStatus = "ready_for_confirmation";
  session.confirmationBlocked = false;
  return say(prompt, "scheduling_confirmation");
}

function offerStaffFallback(session, request, reason) {
  const prompt = reason + " Say send to staff if you want me to record these details for staff review.";
  return offerConfirmation(session, request, prompt, true);
}

async function prepareSchedulingTurn(session, state) {
  const intent = state.intentSchema;
  session.active_intent = intent.intent;
  session.workflow = intent.intent;
  session.slots = state.slots;
  session.workflowSlots = state.slots;
  session.workflowStatus = state.confirmationPending ? "collecting" : state.workflowStatus;
  session.lastAskedSlot = state.nextMissingSlot;
  session.confirmationBlocked = true;
  if (state.handoffRequired && intent.scheduling.operation !== "handoff") {
    return say("I cannot complete this scheduling request here.", "scheduling_handoff");
  }
  if (state.nextMissingSlot) {
    return say(session.routingContext.schema.intake_profile.slotQuestions[state.nextMissingSlot], "scheduling_collect");
  }
  let request;
  try {
    request = prepareSchedulingRequest(session.routingContext, intent.intent, state.slots);
  } catch {
    return say("Please repeat the details for this scheduling request.", "scheduling_collect");
  }
  if (!state.confirmationPending) {
    return say("Please clarify the requested date and time.", "scheduling_collect");
  }
  const summary = Object.entries(request.details)
    .map(([slot, value]) => slot.replace(/_/g, " ") + " " + value).join(", ");
  if (intent.scheduling.operation === "book") {
    const { quote, status } = await dispatchSchedulingReceipt(session.routingContext, request);
    if (status !== "available") {
      const reason = status === "unavailable" ? "The provider reports that those details are unavailable." :
        "I could not verify availability and pricing.";
      return offerStaffFallback(session, request, reason);
    }
    const booking = prepareSchedulingRequest(session.routingContext, intent.intent, request.details, quote);
    return offerConfirmation(session, booking,
      "Available for " + summary + ". The provider's price is " + price(quote) + ". Should I book it?");
  }
  return offerConfirmation(session, request, "Should I " + actions[request.operation] + " for " + summary + "?");
}

async function executeSchedulingTurn(session, turn) {
  const { request } = turn;
  const context = session.routingContext;
  if (turn.staffFallback || request.operation === "handoff") {
    try {
      await require("./confirmedRequestStore").saveConfirmedRequest(context, request.intent, request.details);
    } catch {
      const consent = turn.staffFallback ? "send to staff" : "yes";
      return say("I could not verify that the staff request was saved. Say " + consent + " to retry the same request.",
        "scheduling_handoff_unconfirmed");
    }
    return say("Your request was recorded for staff review. No booking was confirmed.", "scheduling_staff_requested");
  }
  if (request.operation === "quote") {
    const { status, quote } = await dispatchSchedulingReceipt(context, request);
    if (status === "available") {
      return say("The provider confirmed availability at " + price(quote) + ". No booking was made.", "scheduling_quoted");
    }
    return say(replies[status], "scheduling_" + status);
  }
  if (request.operation === "book") {
    if (!turn.uncertain && request.quote.expiresAt <= Date.now()) {
      return offerStaffFallback(session, request, "The quoted price has expired.");
    }
    const { status } = await dispatchSchedulingReceipt(context, request);
    if (status === "rejected" || (status === "not_configured" && !turn.uncertain)) {
      return offerStaffFallback(session, request, status === "rejected" ?
        "The provider declined the booking." : "Booking is currently unavailable.");
    }
    if (status === "booked") {
      return say("The provider confirmed your booking at " + price(request.quote) + ".", "scheduling_booked");
    }
    return say(replies.unconfirmed, "scheduling_unconfirmed");
  }
  const status = await dispatchSchedulingRequest(context, request);
  return say(replies[status], "scheduling_" + status);
}

async function confirmSchedulingTurn(session, utterance) {
  const turn = session.schedulingTurn;
  if (!turn) return null;
  if (turn.inFlight) return turn.inFlight;
  const staffConsent = /^send to staff[.!]?$/i.test(utterance);
  if (turn.staffFallback && !staffConsent && affirm.test(utterance)) {
    return say("Please say send to staff to record a request for review.", "scheduling_staff_consent");
  }
  if (!(turn.staffFallback ? staffConsent : affirm.test(utterance))) {
    if (turn.uncertain && (turn.staffFallback || !["availability", "quote"].includes(turn.request.operation))) {
      if (/^(no|no thanks|stop)[.!]?$/i.test(utterance)) {
        return say("Okay. The previous change is still unconfirmed.", "scheduling_unconfirmed");
      }
      const consent = turn.staffFallback ? "send to staff" : "yes";
      return say("The previous request is unconfirmed. Say " + consent + " to retry the same request.", "scheduling_unconfirmed");
    }
    session.schedulingTurn = null;
    const declined = /^(no|no thanks|stop)[.!]?$/i.test(utterance);
    if (declined || turn.reply) {
      session.workflowStatus = "idle";
      session.active_intent = null;
      session.workflow = null;
      session.slots = {};
      session.workflowSlots = {};
      if (declined) return say("Okay. What else can I help with?", "scheduling_acknowledgement");
    }
    return null;
  }
  if (turn.reply) return turn.reply;

  turn.inFlight = (async () => {
    const reply = await executeSchedulingTurn(session, turn);
    if (session.schedulingTurn !== turn) return reply;
    turn.uncertain = reply.replyType.endsWith("_unconfirmed");
    if (!turn.uncertain) {
      turn.reply = reply;
      session.workflowStatus = "details_confirmed";
      session.lastAskedSlot = null;
    }
    return reply;
  })();
  try {
    return await turn.inFlight;
  } finally {
    turn.inFlight = null;
  }
}

module.exports = { prepareSchedulingTurn, confirmSchedulingTurn };
