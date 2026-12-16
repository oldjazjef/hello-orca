import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:orca_mobile/l10n/app_localizations_de.dart';
import 'package:orca_mobile/l10n/app_localizations_en.dart';
import 'package:orca_mobile/src/ui/home_screen.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

void main() {
  final en = AppLocalizationsEn();
  final de = AppLocalizationsDe();

  setUpAll(() async {
    await initializeDateFormatting('en');
    await initializeDateFormatting('de');
  });

  test('plural messages follow the language rules', () {
    expect(en.runningTasks(1), '1 task running');
    expect(en.runningTasks(3), '3 tasks running');
    expect(de.runningTasks(1), '1 Auftrag läuft');
    expect(de.runningTasks(3), '3 Aufträge laufen');
    expect(en.repoCommits(1), '1 commit');
    expect(de.repoCommits(2), '2 Commits');
  });

  test('dates and times are formatted for the active language', () {
    final time = DateTime(2026, 12, 7, 16, 42);
    expect(dateLabel(time, 'en'), '12/7/2026');
    expect(dateLabel(time, 'de'), '7.12.2026');
    expect(timeLabel(time, 'en'), contains('4:42'));
    expect(timeLabel(time, 'de'), '16:42');
  });

  test('the greeting depends on the time of day and the language', () {
    expect(greetingFor(en, DateTime(2026, 1, 1, 8)), 'Good morning');
    expect(greetingFor(de, DateTime(2026, 1, 1, 8)), 'Guten Morgen');
    expect(greetingFor(en, DateTime(2026, 1, 1, 20)), 'Good evening');
    expect(en.greetingWithName('Good evening', 'Anna'), 'Good evening, Anna');
  });
}
