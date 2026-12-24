# language: de
Funktionalität: Anmeldung

  Grundlage:
    Angenommen der Shop ist geöffnet

  Szenario: Anmeldung mit gültigem Passwort
    Gegeben sei die Kundin "jane@example.com"
    Wenn ich mich mit dem Passwort "Secret#1" anmelde
    Dann sehe ich das Dashboard
    Und der Kopf zeigt "Jane Doe"
    Aber ich sehe kein Admin-Menü

  Szenariogrundriss: Anmeldung als <rolle>
    Gegeben seien die Rollen "<rolle>"
    Dann sehe ich <menü>

    Beispiele:
      | rolle | menü        |
      | Admin | Verwaltung  |
      | Gast  | Startseite  |
