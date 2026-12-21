import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// The hello-orca logo (rounded square, variant C).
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

/// Title row with logo and text, e.g. “hello-orca” or a project name.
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

/// Initials of a name, e.g. “Eme Muster” → “EM”, “coordinator” → “CO”.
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

/// Stable color per name (same name, same color), like the avatar in the web app.
int avatarIndex(String name, int count) {
  var hash = 0;
  for (final unit in name.codeUnits) {
    hash = (hash * 31 + unit) & 0x7fffffff;
  }
  return hash % count;
}

/// Round avatar with initials.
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

/// Small colored status indicator (“Running”, “Succeeded” …).
class Pill extends StatelessWidget {
  const Pill({
    required this.label,
    this.tone = Tone.neutral,
    this.leading,
    super.key,
  });

  final String label;
  final Tone tone;

  /// Small mark in front of the label (dot, spinner); the meaning is always in the label too.
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context).tone(tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(OrcaSizes.pillRadius),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (leading case final leading?) ...[
            leading,
            const SizedBox(width: 5),
          ],
          Flexible(
            child: Text(
              label,
              style: TextStyle(
                color: colors.foreground,
                fontSize: 12,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Dot for online/busy/offline.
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

/// A piece of message text: plain text or an @mention.
typedef BodyPart = ({String text, bool mention});

final RegExp _mentionPattern = RegExp(r'(?<=^|\s)@[a-zA-Z0-9-]+');

/// Splits a message text into text and @mentions (like `bodyParts` in the web app and the server).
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

/// Message text with highlighted @mentions.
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

/// Card with a border in the style of the web app.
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

/// Error display with a retry button.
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
              child: Text(AppLocalizations.of(context).reload),
            ),
          ],
        ),
      ),
    );
  }
}

/// Time of day in local time, formatted for [locale] (e.g. “4:42 PM” or “16:42”).
String timeLabel(DateTime time, String locale) =>
    DateFormat.jm(locale).format(time.toLocal());

/// Date in local time, formatted for [locale] (e.g. “12/7/2026” or “7.12.2026”).
String dateLabel(DateTime time, String locale) =>
    DateFormat.yMd(locale).format(time.toLocal());

/// Replaces the input field when remote work is turned off for the project: the app may only read it.
class ReadOnlyNotice extends StatelessWidget {
  const ReadOnlyNotice({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final tone = colors.tone(Tone.warning);
    return SafeArea(
      top: false,
      child: Container(
        key: const Key('read-only-notice'),
        width: double.infinity,
        color: tone.background,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Row(
          children: [
            Icon(Icons.lock_outline, size: 18, color: tone.foreground),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                l10n.readOnlyNotice,
                style: TextStyle(color: tone.foreground),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
