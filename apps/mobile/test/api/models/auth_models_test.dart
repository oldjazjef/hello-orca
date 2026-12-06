import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('UserProfile.fromJson', () {
    test('liest einen gültigen Benutzer', () {
      final user = UserProfile.fromJson(userJson());
      expect(user.id, userId);
      expect(user.email, 'anna@example.org');
      expect(user.displayName, 'Anna');
      expect(user.isInstanceAdmin, isFalse);
    });

    test('lehnt keine UUID ab', () {
      expect(
        () => UserProfile.fromJson(userJson(id: 'nicht-eine-uuid')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt fehlende Felder und falsche Typen ab', () {
      final missing = userJson()..remove('displayName');
      final wrongType = userJson()..['isInstanceAdmin'] = 'ja';
      expect(
        () => UserProfile.fromJson(missing),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => UserProfile.fromJson(wrongType),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => UserProfile.fromJson(null),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => UserProfile.fromJson(<Object?>[]),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('WorkspaceSummary und WorkspaceListResponse', () {
    test('lesen die Rolle als Enum', () {
      final summary = WorkspaceSummary.fromJson(workspaceJson());
      expect(summary.role, WorkspaceRole.member);
      expect(summary.name, 'Team Alpha');
    });

    test('lehnen unbekannte Rollen ab', () {
      final json = workspaceJson()..['role'] = 'gast';
      expect(
        () => WorkspaceSummary.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lesen die Liste und lehnen eine Liste mit kaputtem Eintrag ab', () {
      final response = WorkspaceListResponse.fromJson({
        'workspaces': [workspaceJson()],
      });
      expect(response.workspaces, hasLength(1));
      expect(
        () => WorkspaceListResponse.fromJson({
          'workspaces': [<String, Object?>{}],
        }),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => WorkspaceListResponse.fromJson({'workspaces': 'x'}),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  test('LoginRequest serialisiert Email und Passwort', () {
    const request = LoginRequest(
      email: 'anna@example.org',
      password: 'geheim-geheim',
    );
    expect(request.toJson(), {
      'email': 'anna@example.org',
      'password': 'geheim-geheim',
    });
  });
}
