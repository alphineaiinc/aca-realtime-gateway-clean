"use strict";

const { prepareSchedulingRequest, dispatchSchedulingRequest } = require("./schedulingProvider");

const actions = {
  availability: "check availability",
  cancel: "cancel this booking",
  reschedule: "reschedule this booking",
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

function prepareSchedulingTurn(session, state) {
  const intent = state.intentSchema;
  session.active_intent = intent.intent;
  session.workflow = intent.intent;
  session.slots = state.slots;
  session.workflowSlots = state.slots;
  session.workflowStatus = state.confirmationPending ? "collecting" : state.workflowStatus;
  session.lastAskedSlot = state.nextMissingSlot;
  session.confirmationBlocked = true;
  if (state.handoffRequired) {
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
  const prompt = "Should I " + actions[request.operation] + " for " + summary + "?";
  if (prompt.length > 260) {
    return say("Please give shorter details for this scheduling request.", "scheduling_collect");
  }
  session.schedulingTurn = { request };
  session.workflowStatus = "ready_for_confirmation";
  session.confirmationBlocked = false;
  return say(prompt, "scheduling_confirmation");
}

async function confirmSchedulingTurn(session, utterance) {
  const turn = session.schedulingTurn;
  if (!turn) return null;
  if (turn.inFlight) return turn.inFlight;
  if (!affirm.test(utterance)) {
    if (turn.uncertain && turn.request.operation !== "availability") {
      if (/^(no|no thanks|stop)[.!]?$/i.test(utterance)) {
        return say("Okay. The previous change is still unconfirmed.", "scheduling_unconfirmed");
      }
      return say("The previous change is unconfirmed. Say yes to check the same request again.", "scheduling_unconfirmed");
    }
    session.schedulingTurn = null;
    const declined = /^(no|no thanks|stop)[.!]?$/i.test(utterance);
    if (declined || turn.result) {
      session.workflowStatus = "idle";
      session.active_intent = null;
      session.workflow = null;
      session.slots = {};
      session.workflowSlots = {};
      if (declined) return say("Okay. What else can I help with?", "scheduling_acknowledgement");
    }
    return null;
  }
  if (turn.result) return say(replies[turn.result], "scheduling_" + turn.result);

  turn.inFlight = (async () => {
    const result = await dispatchSchedulingRequest(session.routingContext, turn.request);
    turn.uncertain = result === "unconfirmed";
    if (!turn.uncertain) {
      turn.result = result;
      session.workflowStatus = "details_confirmed";
      session.lastAskedSlot = null;
    }
    return say(replies[result], "scheduling_" + result);
  })();
  try {
    return await turn.inFlight;
  } finally {
    turn.inFlight = null;
  }
}

module.exports = { prepareSchedulingTurn, confirmSchedulingTurn };
