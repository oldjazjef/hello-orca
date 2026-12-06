import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/session/instance_address.dart';

void main() {
  group('InstanceAddress.parse', () {
    test('ergänzt https ohne Schema', () {
      final address = InstanceAddress.parse('  orca.example.com  ');
      expect(address.baseUrl.toString(), 'https://orca.example.com');
      expect(address.inviteToken, isNull);
      expect(address.label, 'orca.example.com');
    });

    test('behält Port und ein Pfad-Präfix der Instanz', () {
      final address = InstanceAddress.parse('http://192.168.1.20:8080/orca/');
      expect(address.baseUrl.toString(), 'http://192.168.1.20:8080/orca');
      expect(address.label, '192.168.1.20:8080');
    });

    test('liest Instanz und Token aus einem Einladungslink', () {
      final address = InstanceAddress.parse(
        'https://orca.example.com/invite/tok123',
      );
      expect(address.baseUrl.toString(), 'https://orca.example.com');
      expect(address.inviteToken, 'tok123');
    });

    test('liest den Einladungslink hinter einem Pfad-Präfix', () {
      final address = InstanceAddress.parse(
        'https://example.com/orca/invite/tok9',
      );
      expect(address.baseUrl.toString(), 'https://example.com/orca');
      expect(address.inviteToken, 'tok9');
    });

    test('lehnt leere Eingaben, fremde Schemata und Zugangsdaten ab', () {
      expect(() => InstanceAddress.parse('   '), throwsFormatException);
      expect(
        () => InstanceAddress.parse('ftp://orca.example.com'),
        throwsFormatException,
      );
      expect(
        () => InstanceAddress.parse('https://anna:geheim@orca.example.com'),
        throwsFormatException,
      );
      expect(
        () => InstanceAddress.parse('https://orca.example.com/?x=1'),
        throwsFormatException,
      );
    });

    test('lehnt einen Einladungslink ohne Token ab', () {
      expect(
        () => InstanceAddress.parse('https://orca.example.com/invite/'),
        throwsFormatException,
      );
    });
  });
}
