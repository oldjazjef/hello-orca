import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/ui/update_banner.dart';
import 'package:orca_mobile/src/update/app_update.dart';

import '../support/localized_app.dart';
import '../support/memory_key_value_store.dart';

Map<String, Object?> release(String tag, {bool prerelease = false}) {
  final version = tag.replaceFirst('v', '');
  return {
    'tag_name': tag,
    'html_url': 'https://github.com/oldjazjef/hello-orca/releases/tag/$tag',
    'draft': false,
    'prerelease': prerelease,
    'assets': [
      {
        'name': 'Orca-$version.apk',
        'browser_download_url': 'https://github.com/dl/Orca-$version.apk',
      },
      {
        'name': 'Orca-$version-debug.apk',
        'browser_download_url': 'https://github.com/dl/Orca-$version-debug.apk',
      },
    ],
  };
}

({AppUpdateChecker checker, List<Uri> calls, MemoryKeyValueStore store}) setup(
  Object body, {
  String current = '1.0.0',
  String distribution = 'apk',
  int status = 200,
}) {
  final calls = <Uri>[];
  final store = MemoryKeyValueStore();
  final client = MockClient((request) async {
    calls.add(request.url);
    return http.Response(jsonEncode(body), status);
  });
  return (
    checker: AppUpdateChecker(
      httpClient: client,
      store: store,
      currentVersion: current,
      distribution: distribution,
    ),
    calls: calls,
    store: store,
  );
}

void main() {
  test('compares release versions numerically', () {
    expect(isNewerVersion('0.0.10', '0.0.9'), isTrue);
    expect(isNewerVersion('1.0.0', '1.0.0'), isFalse);
    expect(isNewerVersion('v1.1.0', '1.0.9'), isTrue);
    expect(isNewerVersion('1.1.0', ''), isFalse);
  });

  test('reads the APK download of the latest release', () {
    final update = latestReleaseFrom(release('v1.2.0'));
    expect(update?.version, '1.2.0');
    expect(
      update?.downloadUrl.toString(),
      'https://github.com/dl/Orca-1.2.0.apk',
    );
    expect(latestReleaseFrom(release('v1.2.0', prerelease: true)), isNull);
    expect(latestReleaseFrom({'tag_name': 'nightly'}), isNull);
  });

  test('offers a newer APK once per app start', () async {
    final s = setup(release('v1.1.0'));
    final update = await s.checker.check();
    expect(update?.version, '1.1.0');
    await s.checker.check();
    expect(s.calls, [
      Uri.https(
        'api.github.com',
        '/repos/oldjazjef/hello-orca/releases/latest',
      ),
    ]);
  });

  test(
    'stays quiet for Play builds, development builds and old releases',
    () async {
      expect(
        await setup(release('v1.1.0'), distribution: 'play').checker.check(),
        isNull,
      );
      expect(
        await setup(release('v1.1.0'), current: '').checker.check(),
        isNull,
      );
      expect(await setup(release('v1.0.0')).checker.check(), isNull);
      expect(
        await setup({'message': 'rate limit'}, status: 403).checker.check(),
        isNull,
      );
    },
  );

  test('"later" hides this version but not the next one', () async {
    final s = setup(release('v1.1.0'));
    await s.checker.dismiss('1.1.0');
    expect(await s.checker.check(), isNull);
    final next = setup(release('v1.2.0'));
    next.store.values.addAll(s.store.values);
    expect((await next.checker.check())?.version, '1.2.0');
  });

  testWidgets('the banner downloads or goes away', (tester) async {
    final s = setup(release('v1.1.0'));
    final opened = <Uri>[];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: UpdateBanner(
            checker: s.checker,
            openLink: (url) async => opened.add(url),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('hello-orca 1.1.0 is available'), findsOneWidget);
    await tester.tap(find.text('Download'));
    expect(opened.single.toString(), 'https://github.com/dl/Orca-1.1.0.apk');
    await tester.tap(find.text('Later'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('update-banner')), findsNothing);
    expect(s.store.values[AppUpdateChecker.dismissedKey], '1.1.0');
  });
}
