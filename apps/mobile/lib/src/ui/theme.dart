import 'package:material_ui/material_ui.dart';

/// Design-Werte (Tokens) der hello-orca-Oberfläche, übernommen aus `apps/web/src/styles/theme.css` (OKLCH nach sRGB
/// umgerechnet). Hell und dunkel; Markenfarben aus dem Logo: Primär #1572a1, Akzent/Cyan #3fc1d6.
///
/// Widgets lesen Farben nur über `OrcaColors.of(context)` oder das [ColorScheme], nie als rohe Werte.
@immutable
class OrcaColors extends ThemeExtension<OrcaColors> {
  const OrcaColors({
    required this.background,
    required this.foreground,
    required this.card,
    required this.primary,
    required this.primaryForeground,
    required this.secondary,
    required this.muted,
    required this.mutedForeground,
    required this.accent,
    required this.accentForeground,
    required this.destructive,
    required this.border,
    required this.input,
    required this.field,
    required this.neutral,
    required this.info,
    required this.success,
    required this.warning,
    required this.danger,
    required this.purple,
    required this.dotOnline,
    required this.dotBusy,
    required this.dotOffline,
    required this.terminalBackground,
    required this.terminalForeground,
    required this.terminalMuted,
    required this.terminalError,
    required this.terminalAccent,
    required this.avatars,
  });

  static const OrcaColors light = OrcaColors(
    background: Color(0xFFF6F8FA),
    foreground: Color(0xFF121C26),
    card: Color(0xFFFFFFFF),
    primary: Color(0xFF1272A1),
    primaryForeground: Color(0xFFFCFCFC),
    secondary: Color(0xFFEEF2F7),
    muted: Color(0xFFEDF1F4),
    mutedForeground: Color(0xFF596471),
    accent: Color(0xFFD9F4FB),
    accentForeground: Color(0xFF014867),
    destructive: Color(0xFFBE2323),
    border: Color(0xFFDEE4E9),
    input: Color(0xFFB8BFC5),
    field: Color(0xFFFFFFFF),
    neutral: StatusColors(Color(0xFFE9EDF1), Color(0xFF434E5B)),
    info: StatusColors(Color(0xFFD3F1FD), Color(0xFF004E72)),
    success: StatusColors(Color(0xFFD6F6E0), Color(0xFF005730)),
    warning: StatusColors(Color(0xFFFFEEC3), Color(0xFF774500)),
    danger: StatusColors(Color(0xFFFFE5E4), Color(0xFF9B1F1D)),
    purple: StatusColors(Color(0xFFECE7FF), Color(0xFF4E39A1)),
    dotOnline: Color(0xFF35C177),
    dotBusy: Color(0xFFEFA831),
    dotOffline: Color(0xFF77818C),
    terminalBackground: Color(0xFF0D1721),
    terminalForeground: Color(0xFFE0E5EB),
    terminalMuted: Color(0xFF8D9AA8),
    terminalError: Color(0xFFFF847D),
    terminalAccent: Color(0xFF4FCCD9),
    avatars: _avatars,
  );

  static const OrcaColors dark = OrcaColors(
    background: Color(0xFF0B1219),
    foreground: Color(0xFFEAEFF4),
    card: Color(0xFF141D25),
    primary: Color(0xFF53B0DE),
    primaryForeground: Color(0xFF040E19),
    secondary: Color(0xFF212D37),
    muted: Color(0xFF1F2730),
    mutedForeground: Color(0xFFA2ACB7),
    accent: Color(0xFF103846),
    accentForeground: Color(0xFFC8ECF5),
    destructive: Color(0xFFF97676),
    border: Color(0x1FFFFFFF),
    input: Color(0x47FFFFFF),
    field: Color(0xFF070E15),
    neutral: StatusColors(Color(0xFF282F35), Color(0xFFC3CBD4)),
    info: StatusColors(Color(0xFF0B374D), Color(0xFF9FDBF4)),
    success: StatusColors(Color(0xFF0E3721), Color(0xFF9AE5B6)),
    warning: StatusColors(Color(0xFF45310B), Color(0xFFF6D389)),
    danger: StatusColors(Color(0xFF4E2020), Color(0xFFFFB4B0)),
    purple: StatusColors(Color(0xFF362957), Color(0xFFD7CAFF)),
    dotOnline: Color(0xFF35C177),
    dotBusy: Color(0xFFEFA831),
    dotOffline: Color(0xFF77818C),
    terminalBackground: Color(0xFF040A11),
    terminalForeground: Color(0xFFE0E5EB),
    terminalMuted: Color(0xFF8D9AA8),
    terminalError: Color(0xFFFF847D),
    terminalAccent: Color(0xFF4FCCD9),
    avatars: _avatars,
  );

  /// Hintergründe für weisse Initialen (in beiden Themes gleich).
  static const List<Color> _avatars = [
    Color(0xFF0C71A0),
    Color(0xFF008384),
    Color(0xFF237B4D),
    Color(0xFF7B57C8),
    Color(0xFFBD413F),
    Color(0xFF9D6300),
    Color(0xFFA13170),
    Color(0xFF4D667F),
  ];

  /// Markenfarbe Cyan aus dem Logo.
  static const Color brandCyan = Color(0xFF40C1D5);

  final Color background;
  final Color foreground;
  final Color card;
  final Color primary;
  final Color primaryForeground;
  final Color secondary;
  final Color muted;
  final Color mutedForeground;
  final Color accent;
  final Color accentForeground;
  final Color destructive;
  final Color border;
  final Color input;
  final Color field;
  final StatusColors neutral;
  final StatusColors info;
  final StatusColors success;
  final StatusColors warning;
  final StatusColors danger;
  final StatusColors purple;
  final Color dotOnline;
  final Color dotBusy;
  final Color dotOffline;
  final Color terminalBackground;
  final Color terminalForeground;
  final Color terminalMuted;
  final Color terminalError;
  final Color terminalAccent;
  final List<Color> avatars;

  /// Die Farben des aktuellen Themes. Fehlt die Erweiterung (z. B. in einem nackten Test-Widget), gilt Hell.
  static OrcaColors of(BuildContext context) =>
      Theme.of(context).extension<OrcaColors>() ?? light;

  /// Farbpaar einer Statusanzeige.
  StatusColors tone(Tone tone) => switch (tone) {
    Tone.neutral => neutral,
    Tone.info => info,
    Tone.success => success,
    Tone.warning => warning,
    Tone.danger => danger,
    Tone.purple => purple,
  };

  @override
  OrcaColors copyWith() => this;

  @override
  OrcaColors lerp(OrcaColors? other, double t) =>
      other == null || t < 0.5 ? this : other;
}

/// Fläche und Schrift einer Statusanzeige (mindestens 4.5:1 Kontrast).
@immutable
class StatusColors {
  const StatusColors(this.background, this.foreground);

  final Color background;
  final Color foreground;
}

/// Farbton einer Pille (wie `PillVariant` der Webapp).
enum Tone { neutral, info, success, warning, danger, purple }

/// Masse aus den Tokens (rem × 16).
abstract final class OrcaSizes {
  static const double radius = 10;
  static const double cardRadius = 12;
  static const double pillRadius = 999;
  static const double cardPadding = 16;
  static const double gap = 16;
}

/// Material-Theme mit den hello-orca-Tokens.
ThemeData orcaTheme(Brightness brightness) {
  final colors = brightness == Brightness.light
      ? OrcaColors.light
      : OrcaColors.dark;
  final scheme = ColorScheme(
    brightness: brightness,
    primary: colors.primary,
    onPrimary: colors.primaryForeground,
    primaryContainer: colors.accent,
    onPrimaryContainer: colors.accentForeground,
    secondary: colors.primary,
    onSecondary: colors.primaryForeground,
    secondaryContainer: colors.secondary,
    onSecondaryContainer: colors.foreground,
    tertiary: OrcaColors.brandCyan,
    onTertiary: colors.primaryForeground,
    error: colors.destructive,
    onError: colors.primaryForeground,
    surface: colors.background,
    onSurface: colors.foreground,
    onSurfaceVariant: colors.mutedForeground,
    surfaceContainerLowest: colors.card,
    surfaceContainerLow: colors.card,
    surfaceContainer: colors.card,
    surfaceContainerHigh: colors.muted,
    surfaceContainerHighest: colors.muted,
    outline: colors.input,
    outlineVariant: colors.border,
  );
  final controlShape = RoundedRectangleBorder(
    borderRadius: BorderRadius.circular(OrcaSizes.radius),
  );
  const buttonPadding = EdgeInsets.symmetric(horizontal: 16, vertical: 12);
  final base = ThemeData(
    useMaterial3: true,
    brightness: brightness,
    colorScheme: scheme,
  );
  final text = base.textTheme.apply(
    bodyColor: colors.foreground,
    displayColor: colors.foreground,
  );
  return base.copyWith(
    scaffoldBackgroundColor: colors.background,
    canvasColor: colors.background,
    dividerColor: colors.border,
    extensions: [colors],
    textTheme: text.copyWith(
      headlineMedium: text.headlineMedium?.copyWith(
        fontWeight: FontWeight.w700,
        letterSpacing: -0.5,
      ),
      titleLarge: text.titleLarge?.copyWith(fontWeight: FontWeight.w700),
      titleMedium: text.titleMedium?.copyWith(fontWeight: FontWeight.w600),
      titleSmall: text.titleSmall?.copyWith(fontWeight: FontWeight.w600),
    ),
    appBarTheme: AppBarTheme(
      backgroundColor: colors.background,
      foregroundColor: colors.foreground,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      shape: Border(bottom: BorderSide(color: colors.border)),
      titleTextStyle: text.titleMedium?.copyWith(
        fontWeight: FontWeight.w700,
        fontSize: 18,
      ),
    ),
    cardTheme: CardThemeData(
      color: colors.card,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
        side: BorderSide(color: colors.border),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: colors.primary,
        foregroundColor: colors.primaryForeground,
        shape: controlShape,
        padding: buttonPadding,
        textStyle: const TextStyle(fontWeight: FontWeight.w600),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: colors.foreground,
        backgroundColor: colors.card,
        side: BorderSide(color: colors.input),
        shape: controlShape,
        padding: buttonPadding,
        textStyle: const TextStyle(fontWeight: FontWeight.w500),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        foregroundColor: colors.primary,
        shape: controlShape,
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: colors.field,
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.radius),
        borderSide: BorderSide(color: colors.input),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.radius),
        borderSide: BorderSide(color: colors.input),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.radius),
        borderSide: BorderSide(color: colors.primary, width: 2),
      ),
      hintStyle: TextStyle(color: colors.mutedForeground),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: colors.card,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: colors.card,
      surfaceTintColor: Colors.transparent,
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: colors.card,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(OrcaSizes.radius),
        side: BorderSide(color: colors.border),
      ),
    ),
    listTileTheme: ListTileThemeData(iconColor: colors.mutedForeground),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: colors.primary),
    snackBarTheme: const SnackBarThemeData(behavior: SnackBarBehavior.floating),
  );
}
