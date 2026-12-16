import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('UserProfile.fromJson', () {
    test('reads a valid user', () {
      final user = UserProfile.fromJson(userJson());
      expect(user.id, userId);
      expect(user.email, 'anna@example.org');
      expect(user.displayName, 'Anna');
      expect(user.isInstanceAdmin, isFalse);
    });

    test('rejects a non-UUID', () {
      expect(
        () => UserProfile.fromJson(userJson(id: 'not-a-uuid')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects missing fields and wrong types', () {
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

  group('WorkspaceSummary and WorkspaceListResponse', () {
    test('read the role as an enum', () {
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

    test('read the list and reject a list with a broken entry', () {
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

  test('LoginRequest serializes email, password and the app client', () {
    const request = LoginRequest(
      email: 'anna@example.org',
      password: 'geheim-geheim',
    );
    expect(request.toJson(), {
      'email': 'anna@example.org',
      'password': 'geheim-geheim',
      'client': 'app',
    });
  });
}
