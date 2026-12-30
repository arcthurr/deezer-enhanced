# Journal des versions

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et les numéros suivent [SemVer](https://semver.org/lang/fr/).

## [Non publié]

### Ajouté
- **Égaliseur et bass boost** (application Deezer Enhanced) : un bouton à côté des réglages ouvre un égaliseur 10 bandes avec les préréglages d'Android et un bass boost réglable, chacun avec son interrupteur. Le bass boost vient de [BLOWOUT](https://github.com/sucaline/blowout) (GPL-3.0).
- Coins plus arrondis partout (jetons `--bd-r-*`).
- Mix en un clic : la carte mène par un gros bouton lecture, les mix sont préparés à l'avance et partent aussitôt ; un seul carrousel *Vos mix Better Deezer* avec filtres ; la tuile en cours montre un égaliseur et met en pause d'un clic ; « En lecture : … · 14/20 » sur la carte, *Arrêter après ce lot*, *Reprendre votre mix* après un rechargement.
- Dans la barre de lecture, *Moins comme ça* / *Plus comme ça* pour les titres de mix (`Maj −` / `Maj +`), et « Pourquoi ce titre ? » au survol du titre.
- « Mix Better Deezer depuis cet album / cette playlist » dans les menus des cartes ; premiers pas avec les artistes du top Deezer à toucher.
- **Page de mix** : un clic sur une tuile ouvre le mix comme une playlist Deezer, dans l'application (pochette, « Avec … », durée, Lecture, Aléatoire, Renouveler, recherche, tableau des titres avec cœur, artiste, album, durée, popularité, menu par titre et « Pourquoi ce mix ? »). Retour la ferme, Avancer la rouvre, Échap la ferme. Le bouton rond de la tuile (ou Espace) lance toujours la lecture directement.
- Le cœur de la page de mix ajoute le titre à vos coups de cœur Deezer : la seule écriture sur votre compte, uniquement à votre clic.

### Corrigé
- Les coups de cœur Deezer n'étaient pas importés dans l'application Windows : l'import attend désormais avant de proposer de choisir des artistes, réessaie au prochain lancement en cas d'échec et indique son état dans *Réglages › Recommandations*.
- La carte Better Deezer Mix s'aligne sur la colonne de contenu de l'accueil ; la proposition ListenBrainz tient sur une ligne et n'apparaît qu'après 3 mix.

## [1.3.0] — 2026-12-04

### Ajouté
- **Mix Better Deezer** : des mix composés sur votre appareil, d'après ce que vous écoutez, passez et aimez. Carte en tête de l'accueil (*Pour toi*, *Découverte*, *Redécouverte*), « Mix Better Deezer depuis ce titre / cet artiste » dans les menus des titres, un bouton sur les pages d'artistes. Lus par lots de 20 dans la file de Deezer ; la suite arrive quand il reste 3 titres.
- « **Pourquoi ce titre ?** » dans la vue En écoute pour chaque titre d'un mix (« Proche de Niska et Dadju, que vous écoutez souvent le soir · trouvé par Deezer »).
- **Journal d'écoute** local (IndexedDB, sur cet appareil seulement) : écoutes complètes, titres passés, coups de cœur, heure et source. Vos coups de cœur Deezer l'amorcent au premier lancement ; sans historique, le mix demande 3 artistes.
- Le moteur apprend de vos réactions (régression logistique en ligne) et dose ses sources selon ce qui vous plaît (échantillonnage de Thompson, par moment de la journée).
- *Réglages › Recommandations* : curseur Familier ↔ Découverte, sources, **tableau de bord** (titres passés dans vos mix et dans le Flow, découvertes aimées, artistes du moment), export / import / effacement des données.
- **ListenBrainz** en option (coupé par défaut) : artistes proches, radios et tags des données libres de MetaBrainz. Une question unique sur la carte d'accueil, un interrupteur dans les réglages ; coupé, aucune requête vers MetaBrainz.
- Le mix réagit à la session : deux titres d'un artiste passés vite, et il disparaît des lots suivants. Dans la vue En écoute, **Moins comme ça** (passe le titre ; l'artiste sort des mix pour 30 jours) et **Plus comme ça** (5 titres proches juste après).
- **Mix du jour** : vos artistes regroupés par familles de goût, une tuile par famille sur l'accueil, refaits chaque jour.
- **Découvertes de la semaine** : 30 titres renouvelés chaque lundi, avec un badge *Nouveau* jusqu'à la première écoute.
- **Selon l'ambiance** : Chill, Concentration, Énergie, Fête, Nuit, à partir des radios d'ambiance de Deezer, triées selon vos goûts.
- Connecté : votre Flow et vos playlists rejoignent les candidats, et les artistes qui partagent vos playlists avec vos favoris remontent.
- Le « Mix inspiré par ce titre » de Deezer nourrit les mix depuis un titre et *Pour toi*.
- `npm run reco:eval` : évaluation hors ligne d'un journal exporté (recall@50, NDCG@50, face à un classement par popularité).

### Modifié
- `page-bridge.js` (extension) sait aussi lancer une liste de titres et en ajouter à la file, en plus de lire le titre en cours ; il ne copie que les informations publiques du titre.
- Le filtre *Masquer les titres explicites* s'applique aussi aux mix.

### Corrigé
- Vue En écoute : plusieurs artistes s'affichaient collés après la virgule (« GIMS,Mauvais djo »).
- Réglages › Thèmes : les descriptions des thèmes intégrés s'affichent dans la langue choisie, au lieu de rester en anglais.

### Modifié
- Captures et tuiles du Chrome Web Store refaites en anglais et en français, avec les polices actuelles ; cover GitHub en anglais.

## [1.2.0] — 2026-11-25

### Ajouté
- Better Deezer parle espagnol, allemand, italien, portugais et néerlandais, en plus du français et de l'anglais. La langue suit celle de Deezer, ou se choisit dans *Réglages › Apparence*.
- Choix de la police dans *Réglages › Apparence* : Space Grotesk + Inter (par défaut), Bricolage Grotesque + Instrument Sans, Manrope, Sora + DM Sans, Outfit + Figtree ou Plus Jakarta Sans. Le changement se fait en fondu, sans recharger.
- Fiche du Chrome Web Store en 8 langues : nom et résumé traduits dans l'extension (`_locales`), descriptions dans `store/listing/`.
- Lien vers la fiche du Chrome Web Store.

### Modifié
- Nouvelles polices par défaut : Space Grotesk pour les titres, Inter pour l'interface.

### Corrigé
- Vue En écoute : sans paroles (introuvables, instrumental, pas de connexion), la pochette et les boutons se centrent, avec la raison en dessous.
- Vue En écoute : le titre garde « ? », « ! », « : » et « ; » sur la même ligne que le mot précédent, et ses lignes sont équilibrées.

## [1.1.3] — 2026-11-07

### Modifié
- Nouvelle icône : un « b » blanc dont la boucle est un bouton lecture, sur l'accent violet. Source vectorielle dans `store/icon.svg`.

## [1.1.2] — 2026-11-07

### Ajouté
- Icônes de l'extension, prête pour le Chrome Web Store (textes et visuels de la fiche dans `store/`).
- Politique de confidentialité en anglais (`docs/privacy.md`).
- Fichiers de projet open source : guide de contribution, politique de sécurité, modèles d'issues et de pull requests, ce journal.

### Modifié
- Notes de maintenance (`HANDOFF.md`) réécrites pour un dépôt public.
- Messages d'erreur et dépannage : plus de mention d'un dépôt privé.

## [1.1.1] — 2026-11-07

### Modifié
- Bouton lecture du lecteur réduit à 32 px.

### Corrigé
- Ligne d'installation de secours via GitHub CLI.

## [1.1.0] — 2026-11-07

### Ajouté
- Commande `better-deezer`, sur le modèle de `spicetify` : `status`, `update` (avec vérification SHA-256), `apply`, `restore`, `restart`, `logs`, `uninstall`, `version`.
- Entrée *Paramètres Windows › Applications* pour désinstaller.
- README et documentation en français.

### Modifié
- L'application Windows est modifiée directement (`app.asar`), comme Spicetify le fait pour Spotify : plus de lanceur ni de raccourci séparé. Le correctif est remis à l'ouverture de session après une mise à jour de Deezer.
- La barre latérale dépliée est centrée comme la barre repliée.

### Corrigé
- Dans l'application Windows, toutes les entrées de la barre latérale paraissaient actives (routage par le hash).
- Des barres de défilement réapparaissaient sous les carrousels de l'accueil.
- Les chevrons Précédent / Suivant de l'application se superposaient à la barre latérale.
- Popover des recherches récentes : « Tout effacer » et les cœurs restaient au milieu ; première lettre des titres rognée.
- Better Deezer ne démarre plus sur les pages vitrines de deezer.com, seulement sur le lecteur.

## [1.0.0] — 2026-11-07

Première version publique.

### Ajouté
- Thème Graphite (sombre et clair) et 5 autres thèmes intégrés, Marketplace de thèmes de la communauté, installation par lien ou fichier, éditeur avec aperçu en direct et contrôle de lisibilité.
- Modules activables à chaud : vue **En écoute** avec paroles synchronisées (mot à mot quand Deezer les a, sinon LRCLIB), transitions entre les pages, masquage des bannières promotionnelles, minuteur de sommeil avec fondu, accent selon la pochette, mode compact.
- Recherche centrée sur la fenêtre avec bouton Accueil, `Ctrl K`.
- Barre latérale et lecteur flottants ; barre latérale configurable (afficher, masquer, réordonner).
- Volume : curseur qui se déplie au clic, molette (5 %, 1 % avec Maj). Molette sur la pochette du lecteur pour avancer de 5 s.
- Accueil : sections à masquer, ordre Familier / Découverte / selon l'heure, liste *Ne plus me recommander*.
- En-têtes d'album et d'artiste teintés par la pochette, popularité en barre fine, filtre *Masquer les titres explicites*.
- Menus, notifications, modales et toasts restylés ; réglages Better Deezer (`Ctrl ,`) ; carte de bienvenue au premier lancement.
- Extension Chrome / Edge, userscript et installation Windows en une ligne.

[Non publié]: https://github.com/Gabizoc/Better-Deezer/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/Gabizoc/Better-Deezer/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Gabizoc/Better-Deezer/compare/v1.1.3...v1.2.0
[1.1.3]: https://github.com/Gabizoc/Better-Deezer/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/Gabizoc/Better-Deezer/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/Gabizoc/Better-Deezer/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Gabizoc/Better-Deezer/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Gabizoc/Better-Deezer/releases/tag/v1.0.0
