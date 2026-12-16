import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

/// Web (compile check only): the browser sets cookie and origin itself, custom headers are not possible.
Future<LiveConnection> connectLive(Uri uri, Map<String, String> headers) async {
  final channel = WebSocketChannel.connect(uri);
  await channel.ready;
  return _WebLiveConnection(channel);
}

final class _WebLiveConnection implements LiveConnection {
  _WebLiveConnection(this._channel);

  final WebSocketChannel _channel;

  @override
  Stream<Object?> get messages => _channel.stream;

  @override
  void add(String text) => _channel.sink.add(text);

  @override
  Future<void> close() => _channel.sink.close();
}
