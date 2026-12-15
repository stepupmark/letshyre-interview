import { safeMediaUrl } from "./mediaUrl";

const PAGE = "https://interview.letshyre.com/interview/abc";
const S3 =
  "https://letshyre-aws-prod.s3.amazonaws.com/media/interview_answer_audio/x/7_y.webm?X-Amz-Expires=3600&X-Amz-Signature=abc";

describe("safeMediaUrl", () => {
  it("keeps a presigned S3 URL as it is", () => {
    expect(safeMediaUrl(S3, PAGE)).toBe(S3);
  });

  it("resolves a path on the page's own origin", () => {
    expect(safeMediaUrl("/__mock/media/voice-answer.wav", "http://localhost:5173/interview")).toBe(
      "http://localhost:5173/__mock/media/voice-answer.wav",
    );
  });

  it.each([
    ["no value", null],
    ["an empty string", "   "],
    ["a number", 42],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a data: URL", "data:audio/webm;base64,AAAA"],
    ["plain http from elsewhere", "http://letshyre-aws-prod.s3.amazonaws.com/a.webm"],
  ])("refuses %s", (_label, value) => {
    expect(safeMediaUrl(value, PAGE)).toBeNull();
  });
});
