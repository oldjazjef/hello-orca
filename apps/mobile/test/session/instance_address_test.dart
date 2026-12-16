import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/session/instance_address.dart';

void main() {
  group('InstanceAddress.parse', () {
    test('adds https when no scheme is given', () {
      final address = InstanceAddress.parse('  orca.example.com  ');
      expect(address.baseUrl.toString(), 'https://orca.example.com');
      expect(address.inviteToken, isNull);
      expect(address.label, 'orca.example.com');
    });

    test('keeps the port and a path prefix of the instance', () {
      final address = InstanceAddress.parse('http://192.168.1.20:8080/orca/');
      expect(address.baseUrl.toString(), 'http://192.168.1.20:8080/orca');
      expect(address.label, '192.168.1.20:8080');
    });

    test('reads instance and token from an invite link', () {
      final address = InstanceAddress.parse(
        'https://orca.example.com/invite/tok123',
      );
      expect(address.baseUrl.toString(), 'https://orca.example.com');
      expect(address.inviteToken, 'tok123');
    });

    test('reads the invite link behind a path prefix', () {
      final address = InstanceAddress.parse(
        'https://example.com/orca/invite/tok9',
      );
      expect(address.baseUrl.toString(), 'https://example.com/orca');
      expect(address.inviteToken, 'tok9');
    });

    test('rejects empty input, foreign schemes and credentials', () {
      expect(() => InstanceAddress.parse('   '), throwsFormatException);
      expect(
        () => InstanceAddress.parse('ftp://orca.example.com'),
        throwsFormatException,
      );
      expect(
        () => InstanceAddress.parse('https://anna:secret@orca.example.com'),
        throwsFormatException,
      );
      expect(
        () => InstanceAddress.parse('https://orca.example.com/?x=1'),
        throwsFormatException,
      );
    });

    test('rejects an invite link without a token', () {
      expect(
        () => InstanceAddress.parse('https://orca.example.com/invite/'),
        throwsFormatException,
      );
    });
  });
}
