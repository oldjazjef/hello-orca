import 'dart:typed_data';

/// Eine Datei, die mit der nächsten Nachricht hochgeladen wird (z. B. ein Foto vom Handy).
typedef PendingFile = ({String name, Uint8List bytes});
