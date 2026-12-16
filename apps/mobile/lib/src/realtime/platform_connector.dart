import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:orca_mobile/src/realtime/live_connection_web.dart'
    if (dart.library.io) 'package:orca_mobile/src/realtime/live_connection_io.dart'
    as platform;

/// Default connection of the respective platform (native with cookie and origin header).
Future<LiveConnection> connectLive(Uri uri, Map<String, String> headers) =>
    platform.connectLive(uri, headers);
