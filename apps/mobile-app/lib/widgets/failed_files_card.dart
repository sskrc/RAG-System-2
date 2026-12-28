import 'package:flutter/material.dart';

/// The photos a sync or a manual upload could not send, each with its reason,
/// folded away until asked for (feature-gaps-2026-12-28.md).
class FailedFilesCard extends StatelessWidget {
  const FailedFilesCard({
    super.key,
    required this.failed,
    required this.errors,
    this.maxHeight = double.infinity,
  });

  /// How many failed; [errors] holds the reasons of the first ones only.
  final int failed;
  final List<String> errors;

  /// The card scrolls inside itself past this height, for a place that does
  /// not scroll (the bottom bar of the manual upload).
  final double maxHeight;

  @override
  Widget build(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    final tile = ExpansionTile(
      title: Text('失敗したファイル ($failed)'),
      children: [
        for (final e in errors)
          ListTile(dense: true, title: Text(e, style: small)),
        if (failed > errors.length)
          ListTile(
            dense: true,
            title: Text('ほか ${failed - errors.length} 件', style: small),
          ),
      ],
    );
    return Card(
      child: maxHeight.isFinite
          ? ConstrainedBox(
              constraints: BoxConstraints(maxHeight: maxHeight),
              child: SingleChildScrollView(primary: false, child: tile),
            )
          : tile,
    );
  }
}
