# Projektvorgaben

## Testpakete

- Nach abgeschlossenen Änderungen an diesem Projekt immer ein aktuelles TGZ-Paket mit `npm pack` im Projekt-Hauptordner erstellen, außer der Benutzer wünscht ausdrücklich kein TGZ.
- Eine vom Benutzer vorgegebene Versionsnummer verwenden. Bei weiteren Paketänderungen die Patchversion erhöhen, damit neue Testpakete von früheren Paketen unterscheidbar bleiben.
- Die Version in `package.json`, den Changelog und aktuelle Versionsangaben in der Installationsanleitung konsistent halten.
- Vor dem Packen `npm test` ausführen. Bei Fehlern die Ursache beheben; ein ungeprüftes Paket nicht als erfolgreich getestet ausgeben.
- Nach dem Packen Versionsnummer und Paketinhalt prüfen. Bestehende Originalarchive unverändert lassen.
- In der Abschlussantwort das erzeugte TGZ mit absolutem Dateilink sowie das Testergebnis nennen. Tests mit Test-Doubles von Tests gegen ein echtes Active Directory unterscheiden.

## Git und Arbeitsverzeichnis

- Änderungen im aktuellen Checkout durchführen und vorhandene Benutzeränderungen erhalten.
- TGZ-Dateien sind lokale Build-Artefakte und bleiben gemäß `.gitignore` außerhalb der Git-Historie.
- `.local-history-backup/` enthält gesicherte Altbestände; diese unverändert lassen.
