"use strict";

// English request-only pilot. Keep context on the call, and never put
// transcript text, names supplied by the caller or contact details into TTS.
const day = /\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/;
const dateFollowUp = /^(?:(?:and |how about |what about |on |actually |make (?:that|it) |no |instead )*)(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: morning| afternoon| evening| instead)?$/;

function requestReply(session, utterance, information) {
  const text = utterance.toLowerCase().replace(/[’]/g, "'").replace(/[.,?!]/g, " ").replace(/\s+/g," ").trim();
  const state = session.pilotConversation ||= {};
  const previous = state.topic;
  const when = text.match(day)?.[1];
  const date = when && !/^(today|tomorrow)$/.test(when) ? when[0].toUpperCase()+when.slice(1) : when;
  const repeat = /^(?:sorry |please )?(?:(?:can|could) you )?(?:say (?:it|that) again|repeat(?: that| yourself)?|pardon|i missed that)(?: please)?$/;
  if (repeat.test(text)) return state.last || "Of course. How can I help?";
  function answer(line, topic = previous) {
    state.topic = topic;
    state.last = line;
    return line;
  }
  if (/^(?:never mind|nevermind|forget (?:it|that)|start over|clear my request)$/.test(text)) {
    delete session.slots.request;
    delete state.request;
    return answer("Okay, let’s start over. What can I help with?", null);
  }
  if (/^(?:(?:ok|okay) )?(?:bye|goodbye|thanks|thank you|that'?s all|no thanks)(?: bye| very much| so much)?$/.test(text)) {
    return answer(/bye|that'?s all/.test(text) ? "Take care. Bye!" : "You’re welcome.");
  }
  if (/^(?:hello|hey|hi|good morning|good afternoon|good evening)$/.test(text)) {
    return answer("Hi! What can I help with?");
  }
  if (/^(?:are you there|can you hear me(?: now)?|is anyone there)$/.test(text)) {
    return answer("Yes, I can hear you.");
  }
  if (/^(?:are you (?:a |an )?(?:bot|robot|ai|human|real person)|who am i talking to)$/.test(text)) {
    return answer(information || "I’m the automated assistant for this line.");
  }
  if (/^(?:what (?:can you do|can you help (?:me )?with)|how can you help me)$/.test(text)) {
    return answer("We can talk through a request, but I can’t send it from this test line.");
  }
  if (/^(?:did you|have you|can you|will you) (?:send|sent|submit|forward|book|schedule|confirm)(?: it| that| this| my request| my appointment)?(?: yet)?$/.test(text) ||
      /^(?:is (?:it|that|my appointment) (?:booked|confirmed)|was it sent)$/.test(text)) {
    return answer("Nothing was sent or booked. This is a test line.");
  }
  if (information?.includes("verified hours") ||
      /^(?:what (?:are )?(?:your )?hours (?:on |for )?|are you open (?:on )?|what time do you (?:close|open) (?:on )?)(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.test(text) ||
      (previous === "hours" && dateFollowUp.test(text))) {
    if (date) return answer("I can’t confirm the hours for " + date + ".", "hours");
    return answer(previous === "hours" ? "I’m sorry, I still don’t have verified hours." :
      "I don’t have verified hours for this location.", "hours");
  }
  if (information) return answer(information, null);
  if (/^(?:no|nope|that'?s (?:not right|wrong)|no that'?s not (?:it|right))$/.test(text)) {
    return answer(state.request ? "Okay, what should I change?" : "Okay. What did you mean?");
  }
  if (state.request && previous === "request" && dateFollowUp.test(text)) {
    state.request.date = date;
    const preference = " — preferred day: " + date;
    session.slots.request = state.request.original.slice(0,500-preference.length) + preference;
    return answer("Got it, " + date + ". Nothing’s been sent.", "request");
  }
  if (/^(?:what (?:did i (?:say|ask for|request)|do you remember)|what'?s my request)$/.test(text)) {
    if (!state.request) return answer("We haven’t discussed a request yet.");
    const {kind, date} = state.request;
    return answer("We talked about " + kind + (date ? " for " + date : "") + ".", "request");
  }
  if (/^(?:what|when|how|where|why|who|which|is|are|does|do you|can i|could i)\b/.test(text) &&
      !/\b(?:book|schedule|appointment|call me back|callback)\b/.test(text)) {
    return answer("I’m not sure about that. What would you like help with?", null);
  }
  if (!text) return answer("Sorry, could you say that again?");
  const callback = /\b(?:call(?: me| us)? back|callback|return my call)\b/.test(text);
  const visit = /\b(?:appointment|book|booking|visit|schedule)\b/.test(text);
  const kind = callback ? "a callback" : visit ? "an appointment" : "a request";
  if (previous === "request" && state.request?.needsDetail && !visit && !callback) {
    state.request.needsDetail = false;
    state.request.original = (state.request.original + " — " + utterance).slice(0,500);
    session.slots.request = state.request.original;
    return answer("Got it. Is there anything you’d like to change?", "request");
  }
  const original = utterance.slice(0,500);
  session.slots.request = original;
  state.request = {kind, original, date, needsDetail:callback || visit};
  if (callback) return answer("I can’t send a callback request here. What’s the call about?", "request");
  if (visit) return answer("This is a test line, so I can’t book it. What’s the visit for?", "request");
  return answer(previous === "request" ? "Got it. Is there anything you’d like to change?" :
    "I can keep that in mind for this call, but I can’t send it.", "request");
}
module.exports = {requestReply};
