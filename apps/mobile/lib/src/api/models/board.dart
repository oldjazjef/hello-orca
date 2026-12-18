import 'dart:ui' show Offset, Rect;

import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Content of a board element (`BoardElementData`), discriminated by `kind`. The app only shows the board.
sealed class BoardElementData {
  const BoardElementData();

  factory BoardElementData.fromJson(Object? json) => switch (json) {
    {
      'kind': 'stroke',
      'x': num x,
      'y': num y,
      'points': List<Object?> points,
      'color': String color,
      'size': num size,
    } =>
      BoardStroke(
        origin: Offset(x.toDouble(), y.toDouble()),
        points: points.map(_pointOf).toList(),
        color: parseBoardColor(color),
        size: size.toDouble(),
      ),
    {
      'kind': 'shape',
      'shape': String shape,
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'color': String color,
      'size': num size,
    } =>
      BoardShape(
        shape: BoardShapeKind.fromWire(shape),
        x: x.toDouble(),
        y: y.toDouble(),
        w: w.toDouble(),
        h: h.toDouble(),
        color: parseBoardColor(color),
        fill: switch (json['fill']) {
          String fill => parseBoardColor(fill),
          _ => null,
        },
        size: size.toDouble(),
      ),
    {
      'kind': 'text',
      'x': num x,
      'y': num y,
      'text': String text,
      'fontSize': num fontSize,
      'color': String color,
    } =>
      BoardText(
        x: x.toDouble(),
        y: y.toDouble(),
        width: switch (json['w']) {
          num w => w.toDouble(),
          _ => null,
        },
        text: text,
        fontSize: fontSize.toDouble(),
        color: parseBoardColor(color),
      ),
    {
      'kind': 'note',
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'text': String text,
      'color': String color,
    } =>
      BoardNote(
        rect: Rect.fromLTWH(
          x.toDouble(),
          y.toDouble(),
          w.toDouble(),
          h.toDouble(),
        ),
        text: text,
        color: parseBoardColor(color),
      ),
    {
      'kind': 'image',
      'x': num x,
      'y': num y,
      'w': num w,
      'h': num h,
      'fileId': String fileId,
    }
        when isUuid(fileId) =>
      BoardImage(
        rect: Rect.fromLTWH(
          x.toDouble(),
          y.toDouble(),
          w.toDouble(),
          h.toDouble(),
        ),
        fileId: fileId,
        path: switch (json['path']) {
          String path => path,
          _ => null,
        },
      ),
    {'kind': 'comment', 'x': num x, 'y': num y, 'text': String text} =>
      BoardComment(
        position: Offset(x.toDouble(), y.toDouble()),
        text: text,
        resolved: json['resolved'] == true,
        replies: switch (json['replies']) {
          List<Object?> replies => replies.map(BoardReply.fromJson).toList(),
          _ => const <BoardReply>[],
        },
      ),
    _ => throw ApiFormatException.shape('BoardElementData'),
  };

  /// Area the element covers on the board (for fitting the view).
  Rect get bounds;
}

/// Color `#rrggbb` as an ARGB value.
int parseBoardColor(String value) {
  final match = RegExp(r'^#([0-9a-fA-F]{6})$').firstMatch(value);
  if (match == null) {
    throw ApiFormatException.shape('BoardColor');
  }
  return 0xFF000000 | int.parse(match.group(1)!, radix: 16);
}

Offset _pointOf(Object? json) => switch (json) {
  [num x, num y] || [num x, num y, num _] => Offset(x.toDouble(), y.toDouble()),
  _ => throw ApiFormatException.shape('BoardPoint'),
};

/// Freehand stroke; [points] are relative to [origin].
final class BoardStroke extends BoardElementData {
  const BoardStroke({
    required this.origin,
    required this.points,
    required this.color,
    required this.size,
  });

  final Offset origin;
  final List<Offset> points;
  final int color;
  final double size;

  @override
  Rect get bounds {
    var rect = Rect.fromCenter(
      center: origin + points.first,
      width: 0,
      height: 0,
    );
    for (final point in points) {
      rect = rect.expandToInclude(
        Rect.fromCenter(center: origin + point, width: 0, height: 0),
      );
    }
    return rect.inflate(size / 2);
  }
}

enum BoardShapeKind {
  rect('rect'),
  ellipse('ellipse'),
  line('line'),
  arrow('arrow');

  const BoardShapeKind(this.wire);

  final String wire;

  static BoardShapeKind fromWire(String value) =>
      enumFromWire(values, value, 'BoardShape', (kind) => kind.wire);
}

/// Rectangle, ellipse (fill `w`×`h`) or line/arrow from (`x`,`y`) to (`x+w`,`y+h`).
final class BoardShape extends BoardElementData {
  const BoardShape({
    required this.shape,
    required this.x,
    required this.y,
    required this.w,
    required this.h,
    required this.color,
    required this.fill,
    required this.size,
  });

  final BoardShapeKind shape;
  final double x;
  final double y;
  final double w;
  final double h;
  final int color;
  final int? fill;
  final double size;

  @override
  Rect get bounds =>
      Rect.fromPoints(Offset(x, y), Offset(x + w, y + h)).inflate(size);
}

/// Free text; [width] = wrap width, `null` = as wide as the text.
final class BoardText extends BoardElementData {
  const BoardText({
    required this.x,
    required this.y,
    required this.width,
    required this.text,
    required this.fontSize,
    required this.color,
  });

  final double x;
  final double y;
  final double? width;
  final String text;
  final double fontSize;
  final int color;

  @override
  Rect get bounds {
    // Rough estimate; good enough to fit the view.
    final lines = text.split('\n');
    final longest = lines.fold<int>(
      0,
      (max, line) => line.length > max ? line.length : max,
    );
    final w = width ?? longest * fontSize * 0.6;
    return Rect.fromLTWH(x, y, w, lines.length * fontSize * 1.3);
  }
}

/// Sticky note.
final class BoardNote extends BoardElementData {
  const BoardNote({
    required this.rect,
    required this.text,
    required this.color,
  });

  final Rect rect;
  final String text;
  final int color;

  @override
  Rect get bounds => rect;
}

/// Image from Files.
final class BoardImage extends BoardElementData {
  const BoardImage({
    required this.rect,
    required this.fileId,
    required this.path,
  });

  final Rect rect;
  final String fileId;
  final String? path;

  @override
  Rect get bounds => rect;
}

/// Comment pin with replies.
final class BoardComment extends BoardElementData {
  const BoardComment({
    required this.position,
    required this.text,
    required this.resolved,
    required this.replies,
  });

  final Offset position;
  final String text;
  final bool resolved;
  final List<BoardReply> replies;

  @override
  Rect get bounds => Rect.fromLTWH(position.dx, position.dy - 28, 28, 28);
}

/// Reply to a comment.
class BoardReply {
  const BoardReply({
    required this.author,
    required this.text,
    required this.createdAt,
  });

  factory BoardReply.fromJson(Object? json) => switch (json) {
    {
      'author': Object? author,
      'text': String text,
      'createdAt': String createdAt,
    }
        when isIsoTimestamp(createdAt) =>
      BoardReply(
        author: FileAuthor.fromJson(author),
        text: text,
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('BoardReply'),
  };

  final FileAuthor author;
  final String text;
  final DateTime createdAt;
}

/// An element of the board with its order (`z`, larger = further up).
class BoardElement {
  const BoardElement({
    required this.id,
    required this.z,
    required this.data,
    required this.createdBy,
    required this.updatedAt,
  });

  factory BoardElement.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'z': int z,
      'data': Object? data,
      'createdBy': Object? createdBy,
      'updatedAt': String updatedAt,
    }
        when isUuid(id) && isIsoTimestamp(updatedAt) =>
      BoardElement(
        id: id,
        z: z,
        data: BoardElementData.fromJson(data),
        createdBy: FileAuthor.fromJson(createdBy),
        updatedAt: parseIsoTimestamp(updatedAt),
      ),
    _ => throw ApiFormatException.shape('BoardElement'),
  };

  final String id;
  final int z;
  final BoardElementData data;
  final FileAuthor createdBy;
  final DateTime updatedAt;
}

/// Reads the elements of a list; elements of a kind this app does not know yet are skipped instead of failing the board.
List<BoardElement> _elementsOf(List<Object?> list) {
  final elements = <BoardElement>[];
  for (final json in list) {
    try {
      elements.add(BoardElement.fromJson(json));
    } on ApiFormatException {
      continue;
    }
  }
  return elements;
}

/// The whole board (`BoardResponse`). `version` = sequence number of the last change.
class BoardSnapshot {
  const BoardSnapshot({required this.version, required this.elements});

  factory BoardSnapshot.fromJson(Object? json) => switch (json) {
    {'version': int version, 'elements': List<Object?> elements}
        when version >= 0 =>
      BoardSnapshot(version: version, elements: _elementsOf(elements)),
    _ => throw ApiFormatException.shape('BoardResponse'),
  };

  final int version;
  final List<BoardElement> elements;

  /// The board after [changes]: changed elements replaced, deleted ones removed.
  BoardSnapshot apply(BoardChanges changes) {
    final byId = <String, BoardElement>{
      for (final element in elements) element.id: element,
    };
    for (final id in changes.deleted) {
      byId.remove(id);
    }
    for (final element in changes.elements) {
      byId[element.id] = element;
    }
    return BoardSnapshot(
      version: changes.version,
      elements: byId.values.toList(),
    );
  }

  /// Elements in drawing order (bottom first).
  List<BoardElement> get ordered =>
      [...elements]..sort((a, b) => a.z.compareTo(b.z));

  /// Area of all elements; `null` for an empty board.
  Rect? get bounds {
    Rect? rect;
    for (final element in elements) {
      final box = element.data.bounds;
      rect = rect == null ? box : rect.expandToInclude(box);
    }
    return rect;
  }
}

/// Changes since a version (`BoardChangesResponse`).
class BoardChanges {
  const BoardChanges({
    required this.version,
    required this.elements,
    required this.deleted,
    required this.reset,
  });

  factory BoardChanges.fromJson(Object? json) => switch (json) {
    {
      'version': int version,
      'elements': List<Object?> elements,
      'deleted': List<Object?> deleted,
      'reset': bool reset,
    } =>
      BoardChanges(
        version: version,
        elements: _elementsOf(elements),
        deleted: deleted.whereType<String>().toList(),
        reset: reset,
      ),
    _ => throw ApiFormatException.shape('BoardChangesResponse'),
  };

  final int version;
  final List<BoardElement> elements;
  final List<String> deleted;

  /// The version is too old: reload the whole board.
  final bool reset;
}

/// A board of a project without its elements (`BoardInfo`). A project can have several boards.
class BoardInfo {
  const BoardInfo({
    required this.id,
    required this.name,
    required this.elementCount,
    required this.updatedAt,
  });

  factory BoardInfo.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'elementCount': int elementCount,
      'updatedAt': String updatedAt,
    }
        when isUuid(id) && isIsoTimestamp(updatedAt) =>
      BoardInfo(
        id: id,
        name: name,
        elementCount: elementCount,
        updatedAt: parseIsoTimestamp(updatedAt),
      ),
    _ => throw ApiFormatException.shape('BoardInfo'),
  };

  final String id;
  final String name;
  final int elementCount;
  final DateTime updatedAt;
}

/// All boards of a project, oldest first (`BoardListResponse`).
List<BoardInfo> parseBoardList(Object? json) => switch (json) {
  {'boards': List<Object?> boards} => boards.map(BoardInfo.fromJson).toList(),
  _ => throw ApiFormatException.shape('BoardListResponse'),
};

/// Longest name of a board (`BOARD_NAME_MAX`).
const int boardNameMax = 80;
