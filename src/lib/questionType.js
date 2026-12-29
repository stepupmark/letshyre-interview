// The types QuestionRenderer records a voice answer for; they are answered with
// `audio_file` instead of `answer`.
export const isAudioQuestion = (question) =>
  question?.type === "AUDIO" || question?.type === "VOICE";
