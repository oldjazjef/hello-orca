import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Message kinds (`ChatMessageKind`).
enum ChatMessageKind {
  human('human'),
  agent('agent'),
  jobStatus('job_status'),
  system('system');

  const ChatMessageKind(this.wire);

  final String wire;

  static ChatMessageKind fromWire(String value) =>
      enumFromWire(values, value, 'ChatMessageKind', (kind) => kind.wire);
}

/// What an @mention points to (`MentionKind`).
enum MentionKind {
  user('user'),
  team('team'),
  agent('agent');

  const MentionKind(this.wire);

  final String wire;

  static MentionKind fromWire(String value) =>
      enumFromWire(values, value, 'MentionKind', (kind) => kind.wire);
}

/// State of a question from an agent (`QuestionStatus`).
enum QuestionStatus {
  pending('pending'),
  answered('answered'),
  closed('closed');

  const QuestionStatus(this.wire);

  final String wire;

  static QuestionStatus fromWire(String value) =>
      enumFromWire(values, value, 'QuestionStatus', (status) => status.wire);
}

/// An @mention in a message (`Mention`).
class Mention {
  const Mention({required this.kind, required this.id, required this.handle});

  factory Mention.fromJson(Object? json) => switch (json) {
    {'kind': String kind, 'id': String id, 'handle': String handle}
        when isUuid(id) =>
      Mention(kind: MentionKind.fromWire(kind), id: id, handle: handle),
    _ => throw ApiFormatException.shape('Mention'),
  };

  final MentionKind kind;
  final String id;
  final String handle;
}

/// Question from an agent (`ChatQuestion`) if the message is an `ask_human` question.
class ChatQuestion {
  const ChatQuestion({required this.status, required this.answerMessageId});

  factory ChatQuestion.fromJson(Object? json) => switch (json) {
    {'status': String status, 'answerMessageId': String? answerMessageId}
        when answerMessageId == null || isUuid(answerMessageId) =>
      ChatQuestion(
        status: QuestionStatus.fromWire(status),
        answerMessageId: answerMessageId,
      ),
    _ => throw ApiFormatException.shape('ChatQuestion'),
  };

  final QuestionStatus status;
  final String? answerMessageId;
}

/// Image types the chat displays (`ImageMimeType`; no SVG).
enum ImageMimeType {
  png('image/png'),
  jpeg('image/jpeg'),
  gif('image/gif'),
  webp('image/webp');

  const ImageMimeType(this.wire);

  final String wire;

  static ImageMimeType fromWire(String value) =>
      enumFromWire(values, value, 'ImageMimeType', (type) => type.wire);
}

/// An image on a message (`ChatAttachment`); the bytes come from `GET .../attachments/:attachmentId`.
class ChatAttachment {
  const ChatAttachment({
    required this.id,
    required this.mimeType,
    required this.fileName,
    required this.sizeBytes,
  });

  factory ChatAttachment.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'mimeType': String mimeType,
      'fileName': String fileName,
      'sizeBytes': int sizeBytes,
    }
        when isUuid(id) && sizeBytes >= 0 =>
      ChatAttachment(
        id: id,
        mimeType: ImageMimeType.fromWire(mimeType),
        fileName: fileName,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ChatAttachment'),
  };

  final String id;
  final ImageMimeType mimeType;
  final String fileName;
  final int sizeBytes;
}

/// An image from a job thread (`ThreadImage`), for the preview on the job card in the main channel.
class ThreadImage {
  const ThreadImage({
    required this.threadId,
    required this.messageId,
    required this.attachment,
  });

  factory ThreadImage.fromJson(Object? json) => switch (json) {
    {
      'threadId': String threadId,
      'messageId': String messageId,
      'attachment': Object? attachment,
    }
        when isUuid(threadId) && isUuid(messageId) =>
      ThreadImage(
        threadId: threadId,
        messageId: messageId,
        attachment: ChatAttachment.fromJson(attachment),
      ),
    _ => throw ApiFormatException.shape('ThreadImage'),
  };

  /// The thread root (the message that triggered the job).
  final String threadId;
  final String messageId;
  final ChatAttachment attachment;
}

/// Response of `GET .../thread-images` (`ThreadImageListResponse`), ascending by time.
class ThreadImageListResponse {
  const ThreadImageListResponse({required this.images});

  factory ThreadImageListResponse.fromJson(Object? json) => switch (json) {
    {'images': List<Object?> images} => ThreadImageListResponse(
      images: images.map(ThreadImage.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('ThreadImageListResponse'),
  };

  final List<ThreadImage> images;
}

/// A message in the project chat (`ChatMessage`).
class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.projectId,
    required this.threadId,
    required this.kind,
    required this.authorUserId,
    required this.authorName,
    required this.authorAgentId,
    required this.body,
    required this.mentions,
    required this.jobId,
    required this.question,
    required this.planId,
    required this.attachments,
    required this.createdAt,
  });

  factory ChatMessage.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'threadId': String? threadId,
      'kind': String kind,
      'authorUserId': String? authorUserId,
      'authorName': String? authorName,
      'authorAgentId': String? authorAgentId,
      'body': String body,
      'mentions': List<Object?> mentions,
      'jobId': String? jobId,
      'question': Object? question,
      'planId': String? planId,
      'attachments': List<Object?> attachments,
      'createdAt': String createdAt,
    }
        when isUuid(id) &&
            isUuid(projectId) &&
            (threadId == null || isUuid(threadId)) &&
            (authorUserId == null || isUuid(authorUserId)) &&
            (authorAgentId == null || isUuid(authorAgentId)) &&
            (jobId == null || isUuid(jobId)) &&
            (planId == null || isUuid(planId)) &&
            isIsoTimestamp(createdAt) =>
      ChatMessage(
        id: id,
        projectId: projectId,
        threadId: threadId,
        kind: ChatMessageKind.fromWire(kind),
        authorUserId: authorUserId,
        authorName: authorName,
        authorAgentId: authorAgentId,
        body: body,
        mentions: mentions.map(Mention.fromJson).toList(),
        jobId: jobId,
        question: question == null ? null : ChatQuestion.fromJson(question),
        planId: planId,
        attachments: attachments.map(ChatAttachment.fromJson).toList(),
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('ChatMessage'),
  };

  final String id;
  final String projectId;

  /// `null` in the main channel, otherwise the ID of the thread root (the message that triggered a job).
  final String? threadId;
  final ChatMessageKind kind;
  final String? authorUserId;
  final String? authorName;
  final String? authorAgentId;
  final String body;
  final List<Mention> mentions;
  final String? jobId;
  final ChatQuestion? question;
  final String? planId;

  /// Images of the message (e.g. screenshots from an agent); usually empty.
  final List<ChatAttachment> attachments;
  final DateTime createdAt;
}

/// Response of `GET .../messages`: sorted ascending; `nextCursor` fetches older messages.
class ChatMessageListResponse {
  const ChatMessageListResponse({
    required this.messages,
    required this.nextCursor,
  });

  factory ChatMessageListResponse.fromJson(Object? json) => switch (json) {
    {'messages': List<Object?> messages, 'nextCursor': String? nextCursor} =>
      ChatMessageListResponse(
        messages: messages.map(ChatMessage.fromJson).toList(),
        nextCursor: nextCursor,
      ),
    _ => throw ApiFormatException.shape('ChatMessageListResponse'),
  };

  final List<ChatMessage> messages;
  final String? nextCursor;
}

/// A suggestion for @mention completion (`MentionCandidate`).
class MentionCandidate {
  const MentionCandidate({
    required this.kind,
    required this.handle,
    required this.label,
    required this.detail,
  });

  factory MentionCandidate.fromJson(Object? json) => switch (json) {
    {
      'kind': String kind,
      'handle': String handle,
      'label': String label,
      'detail': String? detail,
    } =>
      MentionCandidate(
        kind: MentionKind.fromWire(kind),
        handle: handle,
        label: label,
        detail: detail,
      ),
    _ => throw ApiFormatException.shape('MentionCandidate'),
  };

  final MentionKind kind;
  final String handle;
  final String label;
  final String? detail;
}

/// Response of `GET .../mention-candidates`.
class MentionCandidateListResponse {
  const MentionCandidateListResponse({required this.candidates});

  factory MentionCandidateListResponse.fromJson(Object? json) => switch (json) {
    {'candidates': List<Object?> candidates} => MentionCandidateListResponse(
      candidates: candidates.map(MentionCandidate.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('MentionCandidateListResponse'),
  };

  final List<MentionCandidate> candidates;
}

/// Body of `POST .../messages` (`PostMessageRequest`). With `threadId` the message lands in the job thread.
class PostMessageRequest {
  const PostMessageRequest({required this.body, this.threadId});

  final String body;
  final String? threadId;

  Map<String, Object?> toJson() => {'body': body, 'threadId': threadId};
}
