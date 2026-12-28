import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:provider/provider.dart';

import '../services/progress_throttle.dart';
import '../services/sync_engine.dart';
import '../services/sync_service.dart';
import '../services/sync_store.dart';
import '../state/app_state.dart';
import '../widgets/failed_files_card.dart';

/// 同期モードとは別に、端末の写真をグリッドから選んで手動アップロードする画面。
/// 日付ヘッダーはスクロール位置に追従し、ピンチでの表示密度変更、
/// 長押ししてなぞる選択をまとめて扱う。
class ManualUploadScreen extends StatefulWidget {
  const ManualUploadScreen({super.key});

  @override
  State<ManualUploadScreen> createState() => _ManualUploadScreenState();
}

class _ManualUploadScreenState extends State<ManualUploadScreen> {
  static const _pageSize = 120;
  static const _gridSpacing = 2.0;
  static const _minGridColumns = 2;
  static const _maxGridColumns = 8;
  static const _defaultGridColumns = 4;
  static const _autoScrollEdgeInset = 88.0;
  static const _autoScrollMinStep = 6.0;
  static const _autoScrollMaxStep = 28.0;
  static const _autoScrollInterval = Duration(milliseconds: 30);

  late final bool _includeVideos;
  final ScrollController _scrollController = ScrollController();
  final GlobalKey _headerKey = GlobalKey();
  final GlobalKey _gridViewportKey = GlobalKey();
  final Map<String, Rect> _tileBounds = {};
  final Map<String, VoidCallback> _tileGeometryRefreshers = {};
  final Map<String, int> _assetIndexById = {};

  AssetPathEntity? _album;
  final List<AssetEntity> _assets = [];
  final Set<String> _selected = {};
  SyncStore? _store;

  /// ServerIdentity.key of the server connected when the screen opened.
  String? _server;
  int _totalCount = 0;
  int _nextPage = 0;
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;

  bool _uploading = false;
  bool _cancelRequested = false;
  SyncOutcome? _progress;
  final _progressThrottle = ProgressThrottle(const Duration(milliseconds: 200));

  int _gridColumns = _defaultGridColumns;
  bool _geometryRefreshScheduled = false;
  DateTime? _currentVisibleDay;

  bool _sweepActive = false;
  String? _sweepAnchorId;

  /// Where the sweep last took the selection to.
  int? _sweepIndex;
  bool _sweepRemoveMode = false;
  Set<String> _sweepBaseSelection = {};
  Timer? _sweepAutoScrollTimer;
  Offset? _sweepLastGlobalPosition;
  int _sweepAutoScrollDirection = 0;
  bool _sweepSelectionRefreshScheduled = false;

  final Map<int, Offset> _touchPoints = {};
  bool _pinching = false;
  int _pinchStartColumns = _defaultGridColumns;
  double _pinchStartDistance = 0;

  bool get _hasMore => _album != null && _assets.length < _totalCount;

  @override
  void initState() {
    super.initState();
    final app = context.read<AppState>();
    _includeVideos = app.includeVideos;
    _server = app.serverIdentity?.key;
    _load();
  }

  @override
  void dispose() {
    _progressThrottle.stop();
    _sweepAutoScrollTimer?.cancel();
    _scrollController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
      _album = null;
      _assets.clear();
      _assetIndexById.clear();
      _tileBounds.clear();
      _tileGeometryRefreshers.clear();
      _selected.clear();
      _totalCount = 0;
      _nextPage = 0;
      _sweepActive = false;
      _sweepAnchorId = null;
      _sweepRemoveMode = false;
      _sweepBaseSelection = {};
      _currentVisibleDay = null;
      _progress = null;
    });

    try {
      final permission = await PhotoManager.requestPermissionExtend();
      if (!permission.hasAccess) {
        if (mounted) {
          setState(() => _error = '写真ライブラリへのアクセスが許可されていません');
        }
        return;
      }

      _store = await SyncStore.open();
      // 新しい順に表示する (手動で選ぶのは直近の写真であることが多いため)
      final paths = await PhotoManager.getAssetPathList(
        onlyAll: true,
        type: _includeVideos ? RequestType.common : RequestType.image,
        filterOption: FilterOptionGroup(
          orders: const [
            OrderOption(type: OrderOptionType.createDate, asc: false),
          ],
        ),
      );
      if (!mounted) return;
      if (paths.isEmpty) {
        setState(() => _totalCount = 0);
        return;
      }

      _album = paths.first;
      _totalCount = await _album!.assetCountAsync;
      _nextPage = 0;
      _assets.clear();
      _assetIndexById.clear();
      await _loadMore();
      if (mounted && _assets.isNotEmpty) {
        _currentVisibleDay = SyncEngine.effectiveDate(_assets.first).toLocal();
      }
    } catch (e) {
      if (mounted) setState(() => _error = '写真一覧を取得できません: $e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadMore() async {
    final album = _album;
    if (album == null || _loadingMore || !_hasMore) return;
    _loadingMore = true;
    try {
      final page =
          await album.getAssetListPaged(page: _nextPage, size: _pageSize);
      _nextPage++;
      if (!mounted) return;
      setState(() {
        if (page.isEmpty) {
          _totalCount = _assets.length; // 実際の件数が想定より少なかった
        } else {
          final startIndex = _assets.length;
          _assets.addAll(page);
          for (var i = 0; i < page.length; i++) {
            _assetIndexById[page[i].id] = startIndex + i;
          }
        }
      });
      _scheduleGeometryRefresh();
    } finally {
      _loadingMore = false;
    }
  }

  /// The same rule as the upload's (SyncEngine.upToDateIds), so a photo edited
  /// since can be picked again; except that the size, which the upload asks
  /// for where the times are not known, is not asked for here.
  bool _isUploaded(AssetEntity asset) {
    final server = _server;
    if (server == null) return false;
    return _store?.unchanged(asset.id,
            server: server,
            created: SyncEngine.createdSecond(asset),
            modified: SyncEngine.modifiedSecond(asset)) ??
        false;
  }

  bool _isSelectable(AssetEntity asset) => !_isUploaded(asset);

  void _showUploadedSnack() {
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
      content: Text('この写真はアップロード済みです'),
      duration: Duration(seconds: 1),
    ));
  }

  void _toggle(AssetEntity asset) {
    if (_uploading) return;
    if (_isUploaded(asset)) {
      _showUploadedSnack();
      return;
    }
    setState(() {
      if (!_selected.add(asset.id)) _selected.remove(asset.id);
    });
  }

  void _clearSelection() {
    if (_uploading) return;
    setState(_selected.clear);
    _finishSweep();
  }

  void _applySelection(Set<String> nextSelection) {
    if (_selected.length == nextSelection.length &&
        _selected.containsAll(nextSelection)) {
      return;
    }
    setState(() {
      _selected
        ..clear()
        ..addAll(nextSelection);
    });
  }

  void _beginSweep(
    AssetEntity asset,
    LongPressStartDetails details,
  ) {
    if (_uploading || !_isSelectable(asset)) return;

    final base = Set<String>.from(_selected);
    final next = Set<String>.from(base);
    final alreadySelected = base.contains(asset.id);
    if (alreadySelected) {
      next.remove(asset.id);
    } else {
      next.add(asset.id);
    }

    setState(() {
      _sweepActive = true;
      _sweepAnchorId = asset.id;
      _sweepIndex = _assetIndexById[asset.id];
      _sweepRemoveMode = alreadySelected;
      _sweepBaseSelection = base;
      _sweepLastGlobalPosition = details.globalPosition;
      _sweepAutoScrollDirection = 0;
      _selected
        ..clear()
        ..addAll(next);
    });
    HapticFeedback.selectionClick();
    _scheduleGeometryRefresh();
    _updateSweepAutoScroll(details.globalPosition);
  }

  void _updateSweep(Offset globalPosition) {
    if (!_sweepActive || _sweepAnchorId == null) return;

    _sweepLastGlobalPosition = globalPosition;
    _updateSweepAutoScroll(globalPosition);

    final currentId = _hitTestAsset(globalPosition);
    if (currentId == null) return;

    final anchorIndex = _assetIndexById[_sweepAnchorId!];
    final currentIndex = _assetIndexById[currentId];
    if (anchorIndex == null || currentIndex == null) return;
    if (currentIndex == _sweepIndex) return;
    _sweepIndex = currentIndex;

    final lo = math.min(anchorIndex, currentIndex);
    final hi = math.max(anchorIndex, currentIndex);
    final next = Set<String>.from(_sweepBaseSelection);
    for (var i = lo; i <= hi; i++) {
      final asset = _assets[i];
      if (!_isSelectable(asset)) continue;
      if (_sweepRemoveMode) {
        next.remove(asset.id);
      } else {
        next.add(asset.id);
      }
    }
    _applySelection(next);
  }

  Rect? _galleryBounds() {
    if (_tileBounds.isEmpty) return null;
    final values = _tileBounds.values;
    var bounds = values.first;
    for (final rect in values.skip(1)) {
      bounds = bounds.expandToInclude(rect);
    }
    return bounds;
  }

  Offset _clampToGallery(Offset globalPosition) {
    final bounds = _galleryBounds();
    if (bounds == null) return globalPosition;

    const epsilon = 0.001;
    final clampedDx = globalPosition.dx
        .clamp(bounds.left, math.max(bounds.left, bounds.right - epsilon));
    final clampedDy = globalPosition.dy
        .clamp(bounds.top, math.max(bounds.top, bounds.bottom - epsilon));
    return Offset(clampedDx.toDouble(), clampedDy.toDouble());
  }

  void _finishSweep() {
    _stopSweepAutoScroll();
    if (!_sweepActive && _sweepAnchorId == null) return;
    _sweepActive = false;
    _sweepAnchorId = null;
    _sweepRemoveMode = false;
    _sweepBaseSelection = {};
    _sweepLastGlobalPosition = null;
    _sweepAutoScrollDirection = 0;
  }

  void _stopSweepAutoScroll() {
    _sweepAutoScrollTimer?.cancel();
    _sweepAutoScrollTimer = null;
    _sweepSelectionRefreshScheduled = false;
  }

  String? _hitTestAsset(Offset globalPosition) {
    final galleryPosition = _clampToGallery(globalPosition);

    for (final entry in _tileBounds.entries) {
      if (entry.value.contains(galleryPosition)) return entry.key;
    }

    String? nearestId;
    var nearestDistance = double.infinity;
    for (final entry in _tileBounds.entries) {
      final distance = (entry.value.center - galleryPosition).distance;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = entry.key;
      }
    }
    return nearestId;
  }

  void _registerTileGeometryReporter(String assetId, VoidCallback refresh) {
    _tileGeometryRefreshers[assetId] = refresh;
  }

  void _unregisterTileGeometryReporter(String assetId) {
    _tileGeometryRefreshers.remove(assetId);
    _tileBounds.remove(assetId);
  }

  void _updateTileGeometry(String assetId, Rect? rect) {
    if (rect == null) {
      _tileBounds.remove(assetId);
    } else {
      _tileBounds[assetId] = rect;
    }
  }

  void _scheduleGeometryRefresh() {
    if (_geometryRefreshScheduled || !mounted) return;
    _geometryRefreshScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _geometryRefreshScheduled = false;
      if (!mounted) return;
      for (final refresh in _tileGeometryRefreshers.values.toList(
        growable: false,
      )) {
        refresh();
      }
      _updateVisibleDayFromGeometry();
    });
  }

  void _updateVisibleDayFromGeometry() {
    if (_assets.isEmpty || !mounted) return;

    final headerBox = _headerKey.currentContext?.findRenderObject();
    final headerBottom = headerBox is RenderBox && headerBox.hasSize
        ? (headerBox.localToGlobal(Offset.zero).dy + headerBox.size.height)
        : 0.0;
    final screenBottom = MediaQuery.sizeOf(context).height - 8;

    final visibleEntries = _tileBounds.entries.where((entry) {
      final rect = entry.value;
      return rect.bottom > headerBottom + 1 && rect.top < screenBottom;
    }).toList();

    if (visibleEntries.isEmpty) {
      if (_currentVisibleDay == null && _assets.isNotEmpty) {
        _currentVisibleDay = SyncEngine.effectiveDate(_assets.first).toLocal();
      }
      return;
    }

    visibleEntries.sort((a, b) => a.value.top.compareTo(b.value.top));
    final assetId = visibleEntries.first.key;
    final assetIndex = _assetIndexById[assetId];
    if (assetIndex == null || assetIndex < 0 || assetIndex >= _assets.length) {
      return;
    }
    final nextDay = SyncEngine.effectiveDate(_assets[assetIndex]).toLocal();
    if (_currentVisibleDay == null || !_sameDay(_currentVisibleDay!, nextDay)) {
      setState(() => _currentVisibleDay = nextDay);
    }
  }

  void _scheduleSweepSelectionRefresh() {
    if (_sweepSelectionRefreshScheduled || !mounted) return;
    _sweepSelectionRefreshScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _sweepSelectionRefreshScheduled = false;
      if (!mounted || !_sweepActive || _sweepLastGlobalPosition == null) {
        return;
      }
      _updateSweep(_sweepLastGlobalPosition!);
    });
  }

  Rect? _gridViewportBounds() {
    final renderObject = _gridViewportKey.currentContext?.findRenderObject();
    if (renderObject is! RenderBox || !renderObject.hasSize) return null;
    return renderObject.localToGlobal(Offset.zero) & renderObject.size;
  }

  double _autoScrollStepFor(Offset globalPosition, Rect viewport) {
    final edgeInset = math.min(_autoScrollEdgeInset, viewport.height / 3);
    if (edgeInset <= 0) return 0;

    double strength;
    if (_sweepAutoScrollDirection < 0) {
      strength = ((viewport.top + edgeInset - globalPosition.dy) / edgeInset)
          .clamp(0.0, 1.0);
    } else {
      strength =
          ((globalPosition.dy - (viewport.bottom - edgeInset)) / edgeInset)
              .clamp(0.0, 1.0);
    }
    return _autoScrollMinStep +
        ((_autoScrollMaxStep - _autoScrollMinStep) * strength);
  }

  void _updateSweepAutoScroll(Offset globalPosition) {
    if (!_sweepActive) return;

    _sweepLastGlobalPosition = globalPosition;
    final viewport = _gridViewportBounds();
    if (viewport == null) {
      _stopSweepAutoScroll();
      return;
    }
    final edgeInset = math.min(_autoScrollEdgeInset, viewport.height / 3);
    int nextDirection = 0;
    if (globalPosition.dy <= viewport.top + edgeInset) {
      nextDirection = -1;
    } else if (globalPosition.dy >= viewport.bottom - edgeInset) {
      nextDirection = 1;
    }

    if (nextDirection == 0) {
      _sweepAutoScrollDirection = 0;
      _sweepAutoScrollTimer?.cancel();
      _sweepAutoScrollTimer = null;
      return;
    }

    if (_sweepAutoScrollTimer != null &&
        _sweepAutoScrollDirection == nextDirection) {
      return;
    }

    _sweepAutoScrollDirection = nextDirection;
    _sweepAutoScrollTimer?.cancel();
    _sweepAutoScrollTimer = Timer.periodic(_autoScrollInterval, (_) {
      if (!mounted || !_sweepActive || _sweepLastGlobalPosition == null) {
        _sweepAutoScrollTimer?.cancel();
        _sweepAutoScrollTimer = null;
        return;
      }
      if (!_scrollController.hasClients) return;

      final position = _scrollController.position;
      final currentPointer = _sweepLastGlobalPosition!;
      final currentViewport = _gridViewportBounds();
      if (currentViewport == null) return;
      final step = _autoScrollStepFor(currentPointer, currentViewport);
      final nextOffset = (position.pixels + (_sweepAutoScrollDirection * step))
          .clamp(position.minScrollExtent, position.maxScrollExtent)
          .toDouble();
      if ((nextOffset - position.pixels).abs() < 0.5) {
        _sweepAutoScrollTimer?.cancel();
        _sweepAutoScrollTimer = null;
        return;
      }

      position.jumpTo(nextOffset);
      _scheduleGeometryRefresh();
      _scheduleSweepSelectionRefresh();
    });
  }

  void _handlePointerDown(PointerDownEvent event) {
    if (event.kind != PointerDeviceKind.touch) return;
    _touchPoints[event.pointer] = event.position;

    if (_touchPoints.length == 2) {
      _finishSweep();
      final values = _touchPoints.values.toList(growable: false);
      _pinching = true;
      _pinchStartColumns = _gridColumns;
      _pinchStartDistance = (values[0] - values[1]).distance;
    }
  }

  void _handlePointerMove(PointerMoveEvent event) {
    // The one place the sweep follows the pointer. The tile's own long press
    // would say the same moves again, and ends when the tile scrolls away.
    if (_sweepActive && !_pinching) _updateSweep(event.position);
    if (event.kind != PointerDeviceKind.touch) return;
    _touchPoints[event.pointer] = event.position;

    if (_pinching && _touchPoints.length >= 2) {
      final values = _touchPoints.values.toList(growable: false);
      final distance = (values[0] - values[1]).distance;
      if (_pinchStartDistance > 0) {
        final scale = distance / _pinchStartDistance;
        final nextColumns = (_pinchStartColumns / scale)
            .round()
            .clamp(_minGridColumns, _maxGridColumns);
        if (nextColumns != _gridColumns) {
          setState(() => _gridColumns = nextColumns);
          _scheduleGeometryRefresh();
        }
      }
    }
  }

  void _handlePointerEnd(PointerEvent event) {
    _touchPoints.remove(event.pointer);
    if (_touchPoints.length < 2) {
      _pinching = false;
      _pinchStartDistance = 0;
    }
    if (_sweepActive) {
      _finishSweep();
    }
  }

  Future<void> _upload() async {
    final app = context.read<AppState>();
    final syncService = context.read<SyncService>();
    final messenger = ScaffoldMessenger.of(context);

    final config = await SyncConfig.fromPrefs();
    if (config == null) {
      messenger.showSnackBar(
          const SnackBar(content: Text('同期先フォルダが未設定です (設定タブから選択してください)')));
      return;
    }
    final targets = [
      for (final a in _assets)
        if (_selected.contains(a.id)) a,
    ];
    if (targets.isEmpty) return;

    _finishSweep();
    setState(() {
      _uploading = true;
      _cancelRequested = false;
      _progress = null;
    });
    final outcome = await SyncEngine().uploadAssets(
      config,
      targets,
      shouldCancel: () => _cancelRequested,
      onProgress: (o) {
        if (!mounted) return;
        _progressThrottle(() => setState(() => _progress = o));
      },
    );
    _progressThrottle.stop();
    final store = await SyncStore.open();
    if (!mounted) return;
    setState(() {
      _uploading = false;
      _progress = outcome;
      _store = store;
      _selected.removeWhere((id) {
        final index = _assetIndexById[id];
        return index != null && _isUploaded(_assets[index]);
      });
    });
    await syncService.refreshSyncMeta();
    if (outcome.abortReason == SyncAbortReason.auth) {
      app.markSessionExpired();
      return;
    }
    messenger.showSnackBar(SnackBar(
      content: Text(outcome.ok
          ? 'アップロード: ${outcome.uploaded}件  '
              'スキップ: ${outcome.skipped}件  失敗: ${outcome.failed}件'
          : outcome.fatalError!),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final failures = _progress;
    return Scaffold(
      appBar: AppBar(
        title: const Text('選択してアップロード'),
        actions: [
          if (_gridColumns != _defaultGridColumns)
            Tooltip(
              message: '表示密度を標準に戻す',
              child: IconButton(
                onPressed: _uploading
                    ? null
                    : () {
                        setState(() => _gridColumns = _defaultGridColumns);
                        _scheduleGeometryRefresh();
                      },
                icon: const Icon(Icons.restart_alt),
              ),
            ),
          if (_selected.isNotEmpty && !_uploading)
            TextButton(
              onPressed: _clearSelection,
              child: const Text('選択解除'),
            ),
        ],
      ),
      body: _buildBody(context),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // The reasons stay until the next upload; the message that says
              // how many failed is gone in seconds (feature-gaps-2026-12-28.md).
              if (failures != null && failures.errors.isNotEmpty) ...[
                FailedFilesCard(
                  failed: failures.failed,
                  errors: failures.errors,
                  maxHeight: MediaQuery.sizeOf(context).height * 0.4,
                ),
                const SizedBox(height: 8),
              ],
              _uploading ? _buildProgress(context) : _buildUploadButton(),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildBody(BuildContext context) {
    if (_error != null) {
      return _buildStatePanel(
        context,
        icon: Icons.error_outline,
        title: '写真一覧を取得できません',
        message: _error!,
        actionLabel: '再試行',
        onAction: _load,
      );
    }
    if (_loading) {
      return _buildStatePanel(
        context,
        icon: Icons.hourglass_top,
        title: '写真一覧を読み込み中',
        message: '端末の写真ライブラリを確認しています',
      );
    }
    if (_assets.isEmpty) {
      return _buildStatePanel(
        context,
        icon: Icons.photo_outlined,
        title: '写真が見つかりません',
        message: '写真へのアクセス権限や、端末内の写真数を確認してください',
        actionLabel: '再読み込み',
        onAction: _load,
      );
    }

    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: _handlePointerDown,
      onPointerMove: _handlePointerMove,
      onPointerUp: _handlePointerEnd,
      onPointerCancel: _handlePointerEnd,
      child: NotificationListener<ScrollNotification>(
        onNotification: (notification) {
          if (notification.metrics.extentAfter < 1200 && _hasMore) {
            void triggerLoadMore() {
              if (!_loadingMore) {
                _loadMore();
              }
            }

            triggerLoadMore();
          }
          if (notification is ScrollUpdateNotification ||
              notification is OverscrollNotification ||
              notification is ScrollEndNotification) {
            _scheduleGeometryRefresh();
          }
          return false;
        },
        child: Column(
          children: [
            _buildOverviewPanel(context),
            Expanded(
              child: GridView.builder(
                key: _gridViewportKey,
                controller: _scrollController,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: _gridColumns,
                  mainAxisSpacing: _gridSpacing,
                  crossAxisSpacing: _gridSpacing,
                ),
                itemCount: _assets.length,
                itemBuilder: (context, index) {
                  final asset = _assets[index];
                  return _SelectableAssetTile(
                    key: ValueKey(asset.id),
                    asset: asset,
                    uploaded: _isUploaded(asset),
                    selected: _selected.contains(asset.id),
                    onTap: _toggle,
                    onLongPressStart: _beginSweep,
                    onLongPressEnd: (_, __) => _finishSweep(),
                    onLongPressCancel: _finishSweep,
                    onRegisterGeometryReporter: _registerTileGeometryReporter,
                    onUnregisterGeometryReporter:
                        _unregisterTileGeometryReporter,
                    onGeometryChanged: _updateTileGeometry,
                  );
                },
              ),
            ),
            if (_hasMore || _loadingMore)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    _loadingMore ? '追加読み込み中...' : '下へスクロールで追加読み込み',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildOverviewPanel(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final visibleDay = _currentVisibleDay ??
        (_assets.isNotEmpty
            ? SyncEngine.effectiveDate(_assets.first).toLocal()
            : null);
    final visibleLabel =
        visibleDay != null ? _sectionLabel(visibleDay) : '読み込み中...';
    return Padding(
      key: _headerKey,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: scheme.surface.withValues(alpha: 0.98),
          borderRadius: BorderRadius.circular(16),
          border:
              Border.all(color: scheme.outlineVariant.withValues(alpha: 0.35)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: scheme.primary.withValues(alpha: 0.16),
                shape: BoxShape.circle,
              ),
              child: Icon(Icons.photo_library_outlined, color: scheme.primary),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    visibleLabel,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'スクロールで日付が変わります',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '読み込み済み ${_assets.length} 件 / 全体 $_totalCount 件',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurfaceVariant,
                    ),
                  ),
                  if (_loadingMore) ...[
                    const SizedBox(height: 6),
                    Text(
                      '追加読み込み中...',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: scheme.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                  if (_selected.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      '選択中: ${_selected.length} 件',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: scheme.primary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildStatePanel(
    BuildContext context, {
    required IconData icon,
    required String title,
    required String message,
    String? actionLabel,
    VoidCallback? onAction,
  }) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 520),
          child: Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: scheme.surface.withValues(alpha: 0.98),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                  color: scheme.outlineVariant.withValues(alpha: 0.35)),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: scheme.primary.withValues(alpha: 0.16),
                    shape: BoxShape.circle,
                  ),
                  child: Icon(icon, size: 30, color: scheme.primary),
                ),
                const SizedBox(height: 16),
                Text(
                  title,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  message,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: scheme.onSurfaceVariant,
                  ),
                ),
                if (actionLabel != null && onAction != null) ...[
                  const SizedBox(height: 16),
                  OutlinedButton(
                    onPressed: onAction,
                    child: Text(actionLabel),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  DateTime _dayStart(DateTime dateTime) =>
      DateTime(dateTime.year, dateTime.month, dateTime.day);

  bool _sameDay(DateTime a, DateTime b) =>
      a.year == b.year && a.month == b.month && a.day == b.day;

  String _sectionLabel(DateTime day) {
    final now = DateTime.now();
    final today = _dayStart(now);
    final yesterday = today.subtract(const Duration(days: 1));
    if (_sameDay(day, today)) return '今日';
    if (_sameDay(day, yesterday)) return '昨日';
    const weekdays = ['月', '火', '水', '木', '金', '土', '日'];
    final weekday = weekdays[day.weekday - 1];
    String two(int n) => n.toString().padLeft(2, '0');
    return '${day.year}/${two(day.month)}/${two(day.day)} ($weekday)';
  }

  Widget _buildUploadButton() {
    return FilledButton.icon(
      icon: const Icon(Icons.cloud_upload),
      label: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Text(_selected.isEmpty
            ? '写真を選択してください'
            : '選択した ${_selected.length} 件をアップロード'),
      ),
      onPressed: _selected.isEmpty ? null : _upload,
    );
  }

  Widget _buildProgress(BuildContext context) {
    final p = _progress;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LinearProgressIndicator(
          value: p != null && p.total > 0 ? p.processed / p.total : null,
        ),
        const SizedBox(height: 4),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text('${p?.processed ?? 0} / ${p?.total ?? 0} 件処理'),
            TextButton(
              onPressed: () => _cancelRequested = true,
              child: const Text('キャンセル'),
            ),
          ],
        ),
      ],
    );
  }
}

class _SelectableAssetTile extends StatefulWidget {
  const _SelectableAssetTile({
    super.key,
    required this.asset,
    required this.uploaded,
    required this.selected,
    required this.onTap,
    required this.onLongPressStart,
    required this.onLongPressEnd,
    required this.onLongPressCancel,
    required this.onRegisterGeometryReporter,
    required this.onUnregisterGeometryReporter,
    required this.onGeometryChanged,
  });

  final AssetEntity asset;
  final bool uploaded;
  final bool selected;
  final void Function(AssetEntity asset) onTap;
  final void Function(
    AssetEntity asset,
    LongPressStartDetails details,
  ) onLongPressStart;
  final void Function(AssetEntity asset, LongPressEndDetails details)
      onLongPressEnd;
  final VoidCallback onLongPressCancel;
  final void Function(String assetId, VoidCallback refresh)
      onRegisterGeometryReporter;
  final void Function(String assetId) onUnregisterGeometryReporter;
  final void Function(String assetId, Rect? rect) onGeometryChanged;

  @override
  State<_SelectableAssetTile> createState() => _SelectableAssetTileState();
}

class _SelectableAssetTileState extends State<_SelectableAssetTile> {
  late final VoidCallback _reportGeometry = _reportGeometryNow;

  @override
  void initState() {
    super.initState();
    widget.onRegisterGeometryReporter(widget.asset.id, _reportGeometry);
    WidgetsBinding.instance.addPostFrameCallback((_) => _reportGeometryNow());
  }

  @override
  void didUpdateWidget(covariant _SelectableAssetTile oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.asset.id != widget.asset.id) {
      oldWidget.onUnregisterGeometryReporter(oldWidget.asset.id);
      widget.onRegisterGeometryReporter(widget.asset.id, _reportGeometry);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _reportGeometryNow());
  }

  @override
  void dispose() {
    widget.onUnregisterGeometryReporter(widget.asset.id);
    super.dispose();
  }

  void _reportGeometryNow() {
    if (!mounted) return;
    final renderObject = context.findRenderObject();
    if (renderObject is RenderBox && renderObject.hasSize) {
      final rect = renderObject.localToGlobal(Offset.zero) & renderObject.size;
      widget.onGeometryChanged(widget.asset.id, rect);
    } else {
      widget.onGeometryChanged(widget.asset.id, null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => widget.onTap(widget.asset),
      onLongPressStart: (details) =>
          widget.onLongPressStart(widget.asset, details),
      onLongPressEnd: (details) => widget.onLongPressEnd(widget.asset, details),
      onLongPressCancel: widget.onLongPressCancel,
      child: Stack(
        fit: StackFit.expand,
        children: [
          // アップロード済みは少し暗くして「済」感を出す
          Opacity(
            opacity: widget.uploaded ? 0.55 : 1,
            child: _AssetThumb(widget.asset),
          ),
          if (widget.asset.type == AssetType.video)
            const Positioned(
              left: 4,
              bottom: 4,
              child: Icon(Icons.videocam, size: 16, color: Colors.white70),
            ),
          if (widget.uploaded)
            Positioned(
              right: 4,
              bottom: 4,
              child: Container(
                padding: const EdgeInsets.all(2),
                decoration: BoxDecoration(
                  color: scheme.primary,
                  shape: BoxShape.circle,
                ),
                child: Icon(Icons.check, size: 12, color: scheme.onPrimary),
              ),
            ),
          if (widget.selected) ...[
            Positioned.fill(
              child: DecoratedBox(
                decoration: BoxDecoration(
                  border: Border.all(color: scheme.primary, width: 3),
                ),
              ),
            ),
            Positioned(
              left: 4,
              top: 4,
              child: Icon(Icons.check_circle, size: 20, color: scheme.primary),
            ),
          ],
        ],
      ),
    );
  }
}

class _AssetThumb extends StatefulWidget {
  const _AssetThumb(this.asset);

  final AssetEntity asset;

  @override
  State<_AssetThumb> createState() => _AssetThumbState();
}

class _AssetThumbState extends State<_AssetThumb> {
  late final Future<Uint8List?> _future =
      widget.asset.thumbnailDataWithSize(const ThumbnailSize.square(200));

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<Uint8List?>(
      future: _future,
      builder: (context, snap) {
        final bytes = snap.data;
        if (bytes == null) {
          return ColoredBox(
            color: Theme.of(context).colorScheme.surfaceContainerHighest,
          );
        }
        return Image.memory(bytes, fit: BoxFit.cover, gaplessPlayback: true);
      },
    );
  }
}
