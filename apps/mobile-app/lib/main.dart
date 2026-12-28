import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'screens/home_screen.dart';
import 'screens/login_screen.dart';
import 'services/background_sync.dart';
import 'services/sync_service.dart';
import 'state/app_state.dart';
import 'widgets/leave_pushed_screens.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await BackgroundSync.initialize();
  runApp(const RagPhotoSyncApp());
}

class RagPhotoSyncApp extends StatelessWidget {
  const RagPhotoSyncApp({super.key});

  static final _navigatorKey = GlobalKey<NavigatorState>();

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) => AppState()..init()),
        ChangeNotifierProvider(
          create: (context) => SyncService(context.read<AppState>()),
        ),
      ],
      child: LeavePushedScreens(
        navigatorKey: _navigatorKey,
        child: MaterialApp(
          navigatorKey: _navigatorKey,
          title: 'RAG Photo Sync',
          // Web フロント (index.css) のダーク配色に合わせたダーク専用テーマ
          theme: _buildTheme(),
          themeMode: ThemeMode.dark,
          home: const _RootGate(),
        ),
      ),
    );
  }
}

ThemeData _buildTheme() {
  // Web 側の CSS 変数: --bg-color #05060a / --accent-primary #818cf8 /
  // --accent-secondary #c084fc / --text-primary #f8fafc / --text-secondary #94a3b8
  const bg = Color(0xFF05060A);
  const surface = Color(0xFF10131C);
  const textPrimary = Color(0xFFF8FAFC);
  const textSecondary = Color(0xFF94A3B8);
  const accent = Color(0xFF818CF8);
  const accentSecondary = Color(0xFFC084FC);

  final scheme = ColorScheme.fromSeed(
    seedColor: accent,
    brightness: Brightness.dark,
  ).copyWith(
    primary: accent,
    onPrimary: bg,
    secondary: accentSecondary,
    onSecondary: bg,
    surface: surface,
    onSurface: textPrimary,
    onSurfaceVariant: textSecondary,
    surfaceContainerHighest: const Color(0xFF1C2130),
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: bg,
    appBarTheme: const AppBarTheme(
      backgroundColor: bg,
      foregroundColor: textPrimary,
      elevation: 0,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: const Color(0xFF0A0D14),
      indicatorColor: accent.withValues(alpha: 0.25),
    ),
    cardTheme: CardThemeData(
      color: surface,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: Colors.white.withValues(alpha: 0.10)),
      ),
    ),
    dividerColor: Colors.white.withValues(alpha: 0.10),
    listTileTheme: const ListTileThemeData(iconColor: textSecondary),
  );
}

class _RootGate extends StatelessWidget {
  const _RootGate();

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    switch (app.status) {
      case AuthStatus.loading:
        return const Scaffold(
          body: Center(child: CircularProgressIndicator()),
        );
      case AuthStatus.needsSetup:
      case AuthStatus.unreachable:
        return const LoginScreen();
      case AuthStatus.ready:
        return const HomeScreen();
    }
  }
}
