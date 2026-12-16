import 'dart:typed_data';

/// A file that is uploaded with the next message (e.g. a photo from the phone).
typedef PendingFile = ({String name, Uint8List bytes});
