import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rescue_app/models/alert_message.dart';
import 'package:rescue_app/presentation/router/app_router.dart';
import 'package:rescue_app/screens/event_tab_screen.dart';

void main() {
  final event = AlertMessage(
    id: 42,
    title: 'תאונת דרכים',
    description: 'נדרשת בדיקה בשטח',
    latitude: 32.0853,
    longitude: 34.7818,
    status: 'OPEN',
    priority: 'HIGH',
    location: 'תל אביב',
    createdAt: DateTime(2026, 10, 20),
    updatedAt: DateTime(2026, 10, 20),
  );

  testWidgets('redirects an unauthenticated event URL to sign in',
      (tester) async {
    final session = ValueNotifier(false);
    var loadCalls = 0;
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      initialLocation: AppRoutePaths.eventDetails(event.id),
      loadEvent: (_) async {
        loadCalls += 1;
        return event;
      },
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    expect(router.routeInformationProvider.value.uri.toString(),
        '/sign-in?next=%2Fevents%2F42');
    expect(find.text('ברוך שובך'), findsOneWidget);
    expect(loadCalls, 0);
  });

  testWidgets('loads an authorized event URL', (tester) async {
    final session = ValueNotifier(true);
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      homeBuilder: (_) => const Scaffold(body: Text('Events home')),
      initialLocation: AppRoutePaths.eventDetails(event.id),
      loadEvent: (eventId) async {
        expect(eventId, event.id);
        return event;
      },
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    expect(find.text('אירוע #42'), findsOneWidget);
    expect(find.text('תאונת דרכים'), findsOneWidget);
  });

  testWidgets('loads the new incident when a link opens over another incident',
      (tester) async {
    final session = ValueNotifier(true);
    final loadedIds = <int>[];
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      homeBuilder: (_) => const Scaffold(body: Text('Events home')),
      initialLocation: AppRoutePaths.eventDetails(42),
      loadEvent: (id) async {
        loadedIds.add(id);
        return AlertMessage(
            id: id,
            title: 'Incident $id',
            description: '',
            latitude: 32,
            longitude: 34,
            status: 'CANCELLED',
            priority: 'MEDIUM',
            location: '',
            createdAt: DateTime(2026),
            updatedAt: DateTime(2026));
      },
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(find.text('Incident 42'), findsOneWidget);
    router.go(AppRoutePaths.eventDetails(15));
    await tester.pumpAndSettle();
    expect(loadedIds, [42, 15]);
    expect(find.text('Incident 15'), findsOneWidget);
    expect(find.text('Incident 42'), findsNothing);
  });

  testWidgets('restores an event URL after sign in and redirects on expiry',
      (tester) async {
    final session = ValueNotifier(false);
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      homeBuilder: (_) => const Scaffold(body: Text('Events home')),
      initialLocation: AppRoutePaths.eventDetails(event.id),
      loadEvent: (_) async => event,
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(find.text('ברוך שובך'), findsOneWidget);

    session.value = true;
    await tester.pumpAndSettle();
    expect(find.text('אירוע #42'), findsOneWidget);

    session.value = false;
    await tester.pumpAndSettle();
    expect(find.text('ברוך שובך'), findsOneWidget);
    expect(router.routeInformationProvider.value.uri.toString(),
        '/sign-in?next=%2Fevents%2F42');
  });

  testWidgets('system back returns a direct incident link to Events',
      (tester) async {
    final session = ValueNotifier(true);
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      initialLocation: AppRoutePaths.eventDetails(event.id),
      homeBuilder: (_) => const Scaffold(body: Text('Events home')),
      loadEvent: (_) async => event,
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(find.text('אירוע #42'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Events home'), findsOneWidget);
    expect(router.routeInformationProvider.value.uri.path, AppRoutePaths.home);
  });

  testWidgets('unavailable incident link allows returning to Events',
      (tester) async {
    final session = ValueNotifier(true);
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      initialLocation: AppRoutePaths.eventDetails(event.id),
      homeBuilder: (_) => const Scaffold(body: Text('Events home')),
      loadEvent: (_) async => throw StateError('not found'),
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(find.text('לא ניתן לטעון את האירוע. נסו שוב'), findsOneWidget);
    await tester.tap(find.text('חזרה לאירועים'));
    await tester.pumpAndSettle();
    expect(find.text('Events home'), findsOneWidget);
  });

  testWidgets('returns to Events after backing out of an event detail',
      (tester) async {
    final session = ValueNotifier(true);
    var refreshCount = 0;
    final router = createAppRouter(
      session: session,
      isAuthenticated: () => session.value,
      homeBuilder: (_) => Scaffold(
        body: EventTabScreen(loadAlerts: () async {
          refreshCount++;
          return [event];
        }),
      ),
      loadEvent: (_) async => event,
      initialLocation: AppRoutePaths.home,
    );
    addTearDown(() {
      session.dispose();
      router.dispose();
    });

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();

    await tester.tap(find.text(event.title));
    await tester.pumpAndSettle();
    expect(find.text('אירוע #42'), findsOneWidget);

    router.pop();
    await tester.pumpAndSettle();

    expect(find.text(event.title), findsOneWidget);
    expect(refreshCount, 2);
    expect(router.routeInformationProvider.value.uri.path, AppRoutePaths.home);
  });
}
