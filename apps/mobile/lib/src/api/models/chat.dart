import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Nachrichtentypen (`ChatMessageKind`).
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

/// Worauf eine @mention zeigt (`MentionKind`).
enum MentionKind {
  user('user'),
  team('team'),
  agent('agent');

  const MentionKind(this.wire);

  final String wire;

  static MentionKind fromWire(String value) =>
      enumFromWire(values, value, 'MentionKind', (kind) => kind.wire);
}

/// Zustand einer Frage eines Agents (`QuestionStatus`).
enum QuestionStatus {
  pending('pending'),
  answered('answered'),
  closed('closed');

  const QuestionStatus(this.wire);

  final String wire;

  static QuestionStatus fromWire(String value) =>
      enumFromWire(values, value, 'QuestionStatus', (status) => status.wire);
}

/// Eine @mention in einer Nachricht (`Mention`).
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

/// Eine vorgegebene Antwort auf eine Frage (`QuestionOption`): kurzer Titel und ein Satz, was dann geschieht.
class QuestionOption {
  const QuestionOption({required this.label, required this.description});

  factory QuestionOption.fromJson(Object? json) => switch (json) {
    {'label': String label, 'description': String description} =>
      QuestionOption(label: label, description: description),
    {'label': String label} => QuestionOption(label: label, description: ''),
    _ => throw ApiFormatException.shape('QuestionOption'),
  };

  final String label;
  final String description;
}

/// Frage eines Agents oder des Koordinators (`ChatQuestion`), wenn die Nachricht eine `ask_human`-Frage ist. Sie steht
/// im Thread und als Kopie (`mirror`) im Hauptchat; beantwortet werden kann sie an beiden Stellen. Ältere Server senden
/// nur `status` und `answerMessageId`.
class ChatQuestion {
  const ChatQuestion({
    required this.status,
    required this.answerMessageId,
    this.id,
    this.options = const <QuestionOption>[],
    this.recommended,
    this.choice,
    this.answerText,
    this.answeredBy,
    this.threadId,
    this.mirror = false,
  });

  factory ChatQuestion.fromJson(Object? json) => switch (json) {
    {'status': String status, 'answerMessageId': String? answerMessageId}
        when answerMessageId == null || isUuid(answerMessageId) =>
      ChatQuestion(
        status: QuestionStatus.fromWire(status),
        answerMessageId: answerMessageId,
        id: _uuidOrNull(json['id']),
        options: switch (json['options']) {
          final List<Object?> options =>
            options.map(QuestionOption.fromJson).toList(),
          _ => const <QuestionOption>[],
        },
        recommended: switch (json['recommended']) {
          final int index => index,
          _ => null,
        },
        choice: switch (json['choice']) {
          final int index => index,
          _ => null,
        },
        answerText: switch (json['answerText']) {
          final String text => text,
          _ => null,
        },
        answeredBy: switch (json['answeredBy']) {
          final String name => name,
          _ => null,
        },
        threadId: _uuidOrNull(json['threadId']),
        mirror: json['mirror'] == true,
      ),
    _ => throw ApiFormatException.shape('ChatQuestion'),
  };

  final QuestionStatus status;
  final String? answerMessageId;

  /// ID der Frage (für `POST …/questions/:questionId/answer`); `null` bei älteren Servern.
  final String? id;

  /// Vorgegebene Antworten (2 bis 4); leer, wenn nur frei geantwortet wird.
  final List<QuestionOption> options;

  /// Index der empfohlenen Option.
  final int? recommended;

  /// Index der gewählten Option, sobald beantwortet.
  final int? choice;

  /// Freier Text der Antwort.
  final String? answerText;

  /// Wer geantwortet hat.
  final String? answeredBy;

  /// Thread der Frage (Wurzel des Jobs).
  final String? threadId;

  /// `true` für die Kopie im Hauptchat.
  final bool mirror;

  /// Beantworten geht nur, solange die Frage offen ist und der Server ihre ID liefert.
  bool get canAnswer => status == QuestionStatus.pending && id != null;
}

String? _uuidOrNull(Object? value) =>
    value is String && isUuid(value) ? value : null;

/// Bildtypen, die der Chat anzeigt (`ImageMimeType`; kein SVG).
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

/// Ein Bild an einer Nachricht (`ChatAttachment`); die Bytes liefert `GET .../attachments/:attachmentId`.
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

/// Eine Datei an einer Nachricht (`ChatFile`): liegt in der Ablage des Projekts; `fileId` ist `null`, wenn sie dort
/// inzwischen gelöscht wurde. Die Bytes liefert `GET .../files/:fileId/content`.
class ChatFile {
  const ChatFile({
    required this.fileId,
    required this.path,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
  });

  factory ChatFile.fromJson(Object? json) => switch (json) {
    {
      'fileId': String? fileId,
      'path': String path,
      'fileName': String fileName,
      'mimeType': String mimeType,
      'sizeBytes': int sizeBytes,
    }
        when (fileId == null || isUuid(fileId)) && sizeBytes >= 0 =>
      ChatFile(
        fileId: fileId,
        path: path,
        fileName: fileName,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ChatFile'),
  };

  final String? fileId;
  final String path;
  final String fileName;
  final String mimeType;
  final int sizeBytes;

  /// Ob die App die Datei als Bild zeigt (PNG, JPEG, GIF, WebP; kein SVG).
  bool get isPreviewImage =>
      fileId != null &&
      const {
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/webp',
      }.contains(mimeType.split(';').first.trim().toLowerCase());
}

/// Ein Bild aus einem Job-Thread (`ThreadImage`), für die Vorschau an der Job-Karte im Hauptkanal.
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

  /// Die Thread-Wurzel (die auslösende Nachricht des Jobs).
  final String threadId;
  final String messageId;
  final ChatAttachment attachment;
}

/// Antwort von `GET .../thread-images` (`ThreadImageListResponse`), aufsteigend nach Zeit.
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

/// Eine Nachricht im Projekt-Chat (`ChatMessage`).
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
    required this.files,
    required this.createdAt,
    this.chatId,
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
      'files': List<Object?> files,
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
        files: files.map(ChatFile.fromJson).toList(),
        createdAt: parseIsoTimestamp(createdAt),
        chatId: _chatIdOf(json),
      ),
    _ => throw ApiFormatException.shape('ChatMessage'),
  };

  final String id;
  final String projectId;

  /// `null` im Hauptkanal, sonst die ID der Thread-Wurzel (die auslösende Nachricht eines Jobs).
  final String? threadId;

  /// Eigener Chat der Nachricht (in der Webapp); `null` = Hauptchat. Die App zeigt nur den Hauptchat.
  final String? chatId;

  static String? _chatIdOf(Object? json) {
    if (json is Map) {
      final value = json['chatId'];
      if (value is String && isUuid(value)) {
        return value;
      }
    }
    return null;
  }
  final ChatMessageKind kind;
  final String? authorUserId;
  final String? authorName;
  final String? authorAgentId;
  final String body;
  final List<Mention> mentions;
  final String? jobId;
  final ChatQuestion? question;
  final String? planId;

  /// Bilder der Nachricht (z. B. Screenshots eines Agents); meist leer.
  final List<ChatAttachment> attachments;

  /// Dateien aus der Ablage, die ein Mensch angehängt hat.
  final List<ChatFile> files;
  final DateTime createdAt;
}

/// Antwort von `GET .../messages`: aufsteigend sortiert; `nextCursor` holt ältere Nachrichten.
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

/// Ein Vorschlag für die @mention-Vervollständigung (`MentionCandidate`).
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

/// Antwort von `GET .../mention-candidates`.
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

/// Body von `POST .../messages` (`PostMessageRequest`). Mit `threadId` landet die Nachricht im Job-Thread.
class PostMessageRequest {
  const PostMessageRequest({
    required this.body,
    this.threadId,
    this.fileIds = const <String>[],
  });

  final String body;
  final String? threadId;

  /// Dateien aus der Ablage (vorher mit `PUT .../chat-uploads` hochgeladen), höchstens zehn.
  final List<String> fileIds;

  Map<String, Object?> toJson() => {
    'body': body,
    'threadId': threadId,
    'fileIds': fileIds,
  };
}

/// Antwort von `PUT .../chat-uploads` (`ProjectFile`, hier nur die Felder, die der Chat braucht).
class UploadedFile {
  const UploadedFile({
    required this.id,
    required this.path,
    required this.mimeType,
    required this.sizeBytes,
  });

  factory UploadedFile.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'path': String path,
      'mimeType': String mimeType,
      'sizeBytes': int sizeBytes,
    }
        when isUuid(id) && sizeBytes >= 0 =>
      UploadedFile(
        id: id,
        path: path,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
      ),
    _ => throw ApiFormatException.shape('ProjectFile'),
  };

  final String id;
  final String path;
  final String mimeType;
  final int sizeBytes;
}
