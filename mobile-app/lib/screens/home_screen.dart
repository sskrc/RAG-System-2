import 'package:flutter/material.dart';

import 'server_web_screen.dart';
import 'settings_screen.dart';
import 'sync_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    final isGallery = _index == 1;
    return Scaffold(
      body: IndexedStack(
        index: _index,
        children: [
          const SyncScreen(),
          ServerWebScreen(onExit: () => setState(() => _index = 0)),
          const SettingsScreen(),
        ],
      ),
      // ギャラリー表示中は一覧性を優先してフッターを出さない
      bottomNavigationBar: isGallery
          ? null
          : NavigationBar(
              selectedIndex: _index,
              onDestinationSelected: (i) => setState(() => _index = i),
              destinations: const [
                NavigationDestination(icon: Icon(Icons.cloud_sync), label: '同期'),
                NavigationDestination(
                    icon: Icon(Icons.photo_library), label: 'ギャラリー'),
                NavigationDestination(icon: Icon(Icons.settings), label: '設定'),
              ],
            ),
    );
  }
}
