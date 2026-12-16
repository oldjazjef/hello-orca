# hello-orca-App mit dem eigenen Server verbinden

Schritt für Schritt für Android. Beispiel: hello-orca läuft auf dem PC zu Hause, das Handy ist im gleichen WLAN.

## Vorher, einmalig am PC

1. IP-Adresse des PCs herausfinden: unter Windows `ipconfig`, Zeile «IPv4-Adresse» des WLAN- oder Ethernet-Adapters,
   z. B. `192.168.1.20`. Am besten im Router eine feste IP für den PC einstellen.
2. In der `.env` des Servers:
   ```
   ORCA_PUBLIC_URL=192.168.1.20
   ORCA_TLS_MODE=off
   ```
   und den Server neu starten (`docker compose up -d`). Im Browser am PC gilt danach `http://192.168.1.20`.
3. Windows-Firewall: eingehenden Port 80 für «Privates Netzwerk» erlauben.
4. Test: `http://192.168.1.20` im Browser des Handys öffnen. Erscheint hello-orca, ist der Server erreichbar.
   Kommt nichts an (Rancher Desktop gibt Ports manchmal nur auf localhost frei), in einer Admin-PowerShell:
   `netsh interface portproxy add v4tov4 listenport=80 listenaddress=0.0.0.0 connectport=80 connectaddress=127.0.0.1`.

## App installieren

`Orca-<version>.apk` (oder `Orca-<version>-debug.apk`) aus dem neuesten Release auf dem Handy öffnen und installieren.
Android fragt beim ersten Mal, ob die App (Browser, Dateien) Apps installieren darf. Eine ältere hello-orca-App mit
anderer Paket-ID oder anderem Schlüssel vorher deinstallieren.

## In der App

| | |
|---|---|
| <img src="01-start.png" width="260"> | **1. Start.** Die App fragt nach Server-Adresse, E-Mail und Passwort. |
| <img src="02-sprache.png" width="260"> | **2. Sprache (optional).** Oben rechts das Sprach-Symbol: System, English oder Deutsch. |
| <img src="03-angaben.png" width="260"> | **3. Angaben.** Server-Adresse `http://192.168.1.20` (von unterwegs die öffentliche Adresse, z. B. `https://orca.example.com`), dazu E-Mail und Passwort deines hello-orca-Kontos. Dann **Anmelden**. Ein Einladungslink im Adressfeld geht auch. |
| <img src="04-uebersicht.png" width="260"> | **4. Übersicht.** Deine Projekte; antippen öffnet den Chat. |
| <img src="05-menue.png" width="260"> | **5. Menü.** Über das Profilbild: weiteren **Server wechseln** (mehrere Server möglich), **Sprache**, **Abmelden**. |
| <img src="06-projekt-chat.png" width="260"> | **6. Projekt-Chat.** Nachricht schreiben, mit @ einen Agenten ansprechen (ohne @ antwortet der Koordinator), mit **Foto** ein Bild aus Kamera oder Galerie anhängen. |
| <img src="07-auftrag.png" width="260"> | **7. Auftrag.** Eine Job-Karte antippen: Stand, Change Set, Antworten im Thread. |

## Wenn es nicht klappt

- «Server nicht erreichbar»: Handy im gleichen WLAN? `http://` vor der IP? Test aus Schritt 4 oben.
- Anmeldung schlägt fehl: E-Mail und Passwort wie in der Weboberfläche.
- Von unterwegs geht die Heim-IP nicht: dafür braucht es eine öffentliche Instanz (z. B. über Coolify) oder ein VPN
  wie Tailscale.
