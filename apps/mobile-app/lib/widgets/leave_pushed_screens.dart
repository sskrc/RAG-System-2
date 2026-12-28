import 'package:flutter/widgets.dart';
import 'package:provider/provider.dart';

import '../state/app_state.dart';

/// Goes back to the first screen when the app stops being connected (the
/// session has ended, or a logout). The first screen turns into the login,
/// but under the screens pushed over it: a manual upload whose session ended
/// just stopped, with nothing to see (feature-gaps-2026-12-28.md).
///
/// Only on leaving [AuthStatus.ready]: the login pushes a screen of its own.
class LeavePushedScreens extends StatefulWidget {
  const LeavePushedScreens({
    super.key,
    required this.navigatorKey,
    required this.child,
  });

  final GlobalKey<NavigatorState> navigatorKey;
  final Widget child;

  @override
  State<LeavePushedScreens> createState() => _LeavePushedScreensState();
}

class _LeavePushedScreensState extends State<LeavePushedScreens> {
  late final AppState _app;
  late AuthStatus _status;

  @override
  void initState() {
    super.initState();
    _app = context.read<AppState>();
    _status = _app.status;
    _app.addListener(_changed);
  }

  @override
  void dispose() {
    _app.removeListener(_changed);
    super.dispose();
  }

  void _changed() {
    final before = _status;
    _status = _app.status;
    if (before != AuthStatus.ready || _status == AuthStatus.ready) return;
    widget.navigatorKey.currentState?.popUntil((route) => route.isFirst);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
