import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Das hello-orca-Logo (abgerundetes Quadrat, Variante C).
class OrcaLogo extends StatelessWidget {
  const OrcaLogo({this.size = 32, super.key});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      'assets/orca-icon.png',
      width: size,
      height: size,
      semanticLabel: 'hello-orca',
      filterQuality: FilterQuality.medium,
    );
  }
}

/// Titelzeile mit Logo und Text, z. B. «hello-orca» oder ein Projektname.
class BrandTitle extends StatelessWidget {
  const BrandTitle({required this.title, super.key});

  final String title;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const OrcaLogo(size: 30),
        const SizedBox(width: 10),
        Flexible(child: Text(title, overflow: TextOverflow.ellipsis)),
      ],
    );
  }
}

/// Initialen eines Namens, z. B. «Eme Muster» → «EM», «koordinator» → «KO».
String initialsOf(String name) {
  final words = name
      .trim()
      .split(RegExp(r'[\s_-]+'))
      .where((word) => word.isNotEmpty)
      .toList();
  if (words.isEmpty) {
    return '?';
  }
  if (words.length == 1) {
    final word = words.first;
    return word.substring(0, word.length < 2 ? word.length : 2).toUpperCase();
  }
  return (words[0].substring(0, 1) + words[1].substring(0, 1)).toUpperCase();
}

/// Stabile Farbe je Name (gleicher Name, gleiche Farbe), wie der Avatar der Webapp.
int avatarIndex(String name, int count) {
  var hash = 0;
  for (final unit in name.codeUnits) {
    hash = (hash * 31 + unit) & 0x7fffffff;
  }
  return hash % count;
}

/// Runder Avatar mit Initialen.
class Avatar extends StatelessWidget {
  const Avatar({required this.name, this.size = 36, super.key});

  final String name;
  final double size;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: colors.avatars[avatarIndex(name, colors.avatars.length)],
        shape: BoxShape.circle,
      ),
      child: Text(
        initialsOf(name),
        style: TextStyle(
          color: Colors.white,
          fontWeight: FontWeight.w600,
          fontSize: size * 0.38,
        ),
      ),
    );
  }
}

/// Kleine farbige Statusanzeige («Läuft», «Erfolgreich» …).
class Pill extends StatelessWidget {
  const Pill({required this.label, this.tone = Tone.neutral, super.key});

  final String label;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context).tone(tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(OrcaSizes.pillRadius),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: colors.foreground,
          fontSize: 12,
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

/// Punkt für online/beschäftigt/offline.
class StatusDot extends StatelessWidget {
  const StatusDot({required this.color, super.key});

  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    width: 8,
    height: 8,
    decoration: BoxDecoration(color: color, shape: BoxShape.circle),
  );
}

/// Ein Stück Nachrichtentext: Text oder @mention.
typedef BodyPart = ({String text, bool mention});

final RegExp _mentionPattern = RegExp(r'(?<=^|\s)@[a-zA-Z0-9-]+');

/// Zerlegt einen Nachrichtentext in Text und @mentions (wie `bodyParts` der Webapp und der Server).
List<BodyPart> bodyParts(String body) {
  final parts = <BodyPart>[];
  var last = 0;
  for (final match in _mentionPattern.allMatches(body)) {
    if (match.start > last) {
      parts.add((text: body.substring(last, match.start), mention: false));
    }
    parts.add((text: match.group(0)!, mention: true));
    last = match.end;
  }
  if (last < body.length) {
    parts.add((text: body.substring(last), mention: false));
  }
  return parts;
}

/// Nachrichtentext mit hervorgehobenen @mentions.
class MentionText extends StatelessWidget {
  const MentionText(this.body, {this.style, super.key});

  final String body;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final base = style ?? DefaultTextStyle.of(context).style;
    return SelectableText.rich(
      TextSpan(
        style: base,
        children: [
          for (final part in bodyParts(body))
            part.mention
                ? TextSpan(
                    text: part.text,
                    style: TextStyle(
                      color: colors.accentForeground,
                      backgroundColor: colors.accent,
                      fontWeight: FontWeight.w600,
                    ),
                  )
                : TextSpan(text: part.text),
        ],
      ),
    );
  }
}

/// Karte mit Rand im Stil der Webapp.
class OrcaCard extends StatelessWidget {
  const OrcaCard({
    required this.child,
    this.onTap,
    this.padding = const EdgeInsets.all(OrcaSizes.cardPadding),
    super.key,
  });

  final Widget child;
  final VoidCallback? onTap;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(padding: padding, child: child),
      ),
    );
  }
}

/// Fehleranzeige mit Wiederholen-Knopf.
class ErrorRetry extends StatelessWidget {
  const ErrorRetry({required this.message, required this.onRetry, super.key});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(message, textAlign: TextAlign.center),
            const SizedBox(height: 12),
            OutlinedButton(
              onPressed: onRetry,
              child: const Text('Erneut laden'),
            ),
          ],
        ),
      ),
    );
  }
}

/// Uhrzeit «16:42» in Ortszeit.
String timeLabel(DateTime time) {
  final local = time.toLocal();
  String two(int value) => value.toString().padLeft(2, '0');
  return '${two(local.hour)}:${two(local.minute)}';
}

/// Datum «7.12.2026» in Ortszeit.
String dateLabel(DateTime time) {
  final local = time.toLocal();
  return '${local.day}.${local.month}.${local.year}';
}
