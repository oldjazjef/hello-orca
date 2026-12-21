import { z } from "zod";
import { FilePath, ProjectFile } from "./files.js";
import { ReferenceSlug } from "./references.js";

// Image review: an agent submits images from Files (`request_review`), optionally against a reference. The chat shows
// them next to the reference images as a card in the thread and the main chat; a human approves or rejects each image
// with a comment and marks on the image. The agent waits for the verdicts like for `ask_human` and reworks rejected
// images. Approved images can be added to the reference as further reference images.

/** Maximum number of images in one review. */
export const REVIEW_IMAGES_MAX = 12;
/** Maximum number of marks on one image. */
export const REVIEW_MARKS_MAX = 10;
/** Maximum length of a comment on an image or on the whole review. */
export const REVIEW_COMMENT_MAX_LENGTH = 2000;

/** A mark on an image: position relative to the image, 0..1 from the left and from the top. */
export const ReviewMark = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type ReviewMark = z.infer<typeof ReviewMark>;

/** A human's verdict on one image. */
export const ReviewVerdict = z.object({
  approved: z.boolean(),
  comment: z.string().trim().max(REVIEW_COMMENT_MAX_LENGTH).default(""),
  marks: z.array(ReviewMark).max(REVIEW_MARKS_MAX).default([]),
});
export type ReviewVerdict = z.infer<typeof ReviewVerdict>;
export type ReviewVerdictInput = z.input<typeof ReviewVerdict>;

/** The reference a review compares against, as it was when the review was requested. */
export const ReviewReference = z.object({
  slug: ReferenceSlug,
  name: z.string(),
  images: z.array(ProjectFile),
});
export type ReviewReference = z.infer<typeof ReviewReference>;

/** A review as the chat shows it (part of `ChatQuestion`). */
export const ImageReview = z.object({
  reference: ReviewReference.nullable(),
  images: z.array(ProjectFile).min(1).max(REVIEW_IMAGES_MAX),
  /** One verdict per image, in the same order, once reviewed; `null` while open or if answered only in words. */
  verdicts: z.array(ReviewVerdict).nullable().default(null),
});
export type ImageReview = z.infer<typeof ImageReview>;

/** Input of the agent tool `request_review`. */
export const RequestReviewInput = z.object({
  /** Paths of the images in Files (put them there with `write_file` first). */
  images: z.array(FilePath).min(1, { error: "Name at least one image." }).max(REVIEW_IMAGES_MAX, { error: `At most ${String(REVIEW_IMAGES_MAX)} images per review.` }),
  /** Slug or name of the reference the images must match. */
  reference: z.string().min(1).max(80).optional(),
  /** Short note for the human: what the images are and what to look at. */
  note: z.string().trim().max(REVIEW_COMMENT_MAX_LENGTH).default(""),
});
export type RequestReviewInput = z.infer<typeof RequestReviewInput>;

/** Verdict on one image as the agent gets it. */
export const ReviewedImage = ReviewVerdict.extend({
  path: z.string(),
  /** Copy of the image in Files with the marks drawn in as numbered circles; absent without marks (or on older servers). */
  marked: z.string().optional(),
});
export type ReviewedImage = z.infer<typeof ReviewedImage>;

/** Result of `request_review`: the verdicts per image, or only a written answer. */
export const RequestReviewResult = z.object({
  tool: z.literal("request_review"),
  /** The answer message in the thread. */
  messageId: z.uuid(),
  author: z.string().nullable(),
  /** `null` if the human answered only in words (e.g. a message in the thread). */
  images: z.array(ReviewedImage).nullable(),
  comment: z.string().nullable(),
});
export type RequestReviewResult = z.infer<typeof RequestReviewResult>;

/** Body of `POST …/questions/:questionId/review`: one verdict per image and an optional overall comment. */
export const ReviewAnswerRequest = z.object({
  verdicts: z.array(ReviewVerdict).min(1).max(REVIEW_IMAGES_MAX),
  comment: z.string().trim().max(REVIEW_COMMENT_MAX_LENGTH).default(""),
});
export type ReviewAnswerRequest = z.output<typeof ReviewAnswerRequest>;
export type ReviewAnswerRequestInput = z.input<typeof ReviewAnswerRequest>;

/** Body of `POST …/references/:slug/images`: copy an image from Files into the reference. */
export const AddReferenceImageRequest = z.object({ fileId: z.uuid() });
export type AddReferenceImageRequest = z.infer<typeof AddReferenceImageRequest>;

/** Position of a mark in words, e.g. "40% from the left, 12% from the top". */
export function describeMark(mark: ReviewMark): string {
  return `${String(Math.round(mark.x * 100))}% from the left, ${String(Math.round(mark.y * 100))}% from the top`;
}

/** Text of the verdicts for the agent: per image approved or rejected, comment and marks, then the overall comment. */
export function reviewTextForAgent(images: readonly ReviewedImage[], comment: string | null): string {
  const approved = images.filter((image) => image.approved).length;
  const lines = [`Review: ${String(approved)} of ${String(images.length)} images approved.`];
  for (const [index, image] of images.entries()) {
    lines.push(`${String(index + 1)}. ${image.path}: ${image.approved ? "approved" : "REJECTED"}${image.comment === "" ? "" : ` — ${image.comment}`}`);
    for (const [markIndex, mark] of image.marks.entries()) {
      lines.push(`   mark ${String(markIndex + 1)} at ${describeMark(mark)}`);
    }
    if (image.marked !== undefined) {
      lines.push(`   The marks are drawn into a copy as numbered red circles: ${image.marked} (fetch it with read_file and look at it before you rework the image).`);
    }
  }
  if (comment !== null && comment !== "") {
    lines.push(`Overall comment: ${comment}`);
  }
  if (approved < images.length) {
    lines.push("Rework the rejected images (keep the approved ones), then request a new review with request_review.");
  }
  return lines.join("\n");
}

/** Text of the answer message in the thread, as humans read it. */
export function reviewSummary(
  verdicts: readonly ReviewVerdict[],
  comment: string,
  context: { readonly jobNumber?: number; readonly paths?: readonly string[] } = {},
): string {
  const approved = verdicts.filter((verdict) => verdict.approved).length;
  const job = context.jobNumber === undefined ? "" : ` (#${String(context.jobNumber)})`;
  const head = approved === verdicts.length ? `Approved${job}: all ${String(verdicts.length)} images.` : `Reviewed${job}: ${String(approved)} of ${String(verdicts.length)} images approved, ${String(verdicts.length - approved)} rejected.`;
  const rejected = verdicts
    .map((verdict, index) => {
      if (verdict.approved) {
        return undefined;
      }
      const name = imageName(context.paths?.[index]);
      return `- Image ${String(index + 1)}${name === "" ? "" : ` (\`${name}\`)`}: ${verdict.comment === "" ? "rejected" : verdict.comment}`;
    })
    .filter((line): line is string => line !== undefined);
  return [head, ...rejected, ...(comment === "" ? [] : ["", comment])].join("\n");
}

/** File name of a path in Files (last segment); empty without a path. */
function imageName(path: string | undefined): string {
  return path === undefined ? "" : (path.split("/").pop() ?? path);
}
