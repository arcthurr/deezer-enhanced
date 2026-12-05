# Étude : un moteur de recommandation pour Better Deezer

> Étude du 4 décembre 2026. Chaque API citée comme « vérifiée » a été appelée ce jour-là et a renvoyé une vraie réponse. Le reste est marqué **à vérifier**.

## 1. Objectif

Faire écouter à chacun des titres qu'il va aimer et qu'il n'aurait pas trouvés seul, mieux que le Flow de Deezer, avec ce qu'une extension peut faire.

Le moteur sera « le meilleur possible » s'il réussit sur cinq points mesurables :

| Critère | Mesure | Cible V1 |
| --- | --- | --- |
| Pertinence | Part des titres du mix passés en moins de 30 s | < 25 % (le Flow sert de référence, mesurée chez l'utilisateur) |
| Découverte | Part des titres d'artistes jamais écoutés | Réglable, 30 % par défaut |
| Satisfaction | Coups de cœur et ajouts à une playlist pour 100 titres | Plus haut que le Flow |
| Explicabilité | Chaque titre a un « Pourquoi ce titre ? » vrai | 100 % |
| Sobriété | Requêtes réseau par mix de 50 titres, avec le cache | < 40 |

## 2. Comment font les grands, et ce qu'on peut reprendre

Les systèmes de Spotify, Apple Music ou Deezer combinent quatre familles de signaux :

1. **Le filtrage collaboratif** : « les gens qui écoutent X écoutent aussi Y », calculé sur les écoutes de tous les utilisateurs. C'est le plus puissant.
2. **Le contenu** : analyse audio (tempo, énergie, timbre), genres, labels, dates.
3. **Le texte et la culture** : tags, articles, playlists de la communauté.
4. **Le contexte et le retour immédiat** : heure, appareil, passages, coups de cœur. Spotify a décrit publiquement une approche par *bandits contextuels*, qui alterne exploitation et exploration et explique ses choix (article « Explore, Exploit, Explain », 2018).

**Ce qu'une extension ne peut pas faire :**
- calculer elle-même un filtrage collaboratif, faute des écoutes des autres ;
- modifier les algorithmes de Deezer, qui tournent sur ses serveurs.

**Ce qu'elle peut faire :**
- **emprunter** le filtrage collaboratif déjà calculé par d'autres : les artistes similaires et les radios de Deezer, les données de ListenBrainz ;
- **classer** les candidats localement selon un profil très fin de l'utilisateur ;
- **apprendre en continu** de ses réactions, avec un bandit, comme Spotify ;
- **expliquer** chaque choix.

Le Flow optimise pour l'ensemble des utilisateurs de Deezer. Un moteur local optimise pour une seule personne, avec tout son historique et ses réglages. C'est là qu'on peut le battre.

## 3. Les sources, testées le 4 décembre 2026

### 3.1 Deezer, API publique (`api.deezer.com`) : vérifiée, sans clé

CORS ouvert pour `https://www.deezer.com`, donc appelable depuis le content script.

| Point d'accès | Rôle | Résultat du test |
| --- | --- | --- |
| `/artist/{id}/related` | Artistes similaires, issus du collaboratif de Deezer | GIMS : Black M, Soprano, Lartiste, Sexion d'Assaut, Marwa Loud (20 au total) |
| `/artist/{id}/radio` | Radio d'artiste (titres choisis par Deezer) | Mélange de GIMS et d'artistes proches |
| `/artist/{id}/top` | Titres phares, avec leur `rank` (popularité) | OK |
| `/track/{id}` | `isrc`, `bpm`, `gain`, `release_date`, `explicit_lyrics`, `rank`, `contributors` | `bpm` vaut souvent 0 : inutilisable en l'état. `isrc` est fiable. |
| `/track/isrc:{ISRC}` | Retrouver un titre Deezer depuis un ISRC | OK : c'est le pont avec MusicBrainz |
| `/search?q=artist:"…" track:"…"` | Retrouver un titre par son nom | OK |
| `/album/{id}` | Genres, label | Genres très larges (« Pop » pour un album de rap) |
| `/chart/{genre}/tracks` | Tendances | OK |
| `/user/{id}/tracks`, `/flow` | Coups de cœur et Flow d'un profil **public** | OK sans jeton |
| `/user/me/history` | Historique | **Refusé** sans jeton OAuth |

### 3.2 Deezer, API privée (`pipe.deezer.com`, GraphQL) : à vérifier

L'extension l'utilise déjà pour les paroles, avec le jeton court de `auth.deezer.com`. Le site s'en sert sûrement pour l'historique récent, les coups de cœur et les playlists de l'utilisateur. Les requêtes exactes restent à relever dans l'onglet Réseau d'une session connectée.

Règle : uniquement en lecture, peu de requêtes, résultats mis en cache. Si cette API change, le moteur tourne quand même sur l'historique local (§ 4.1).

### 3.3 Lecteur Deezer (`window.dzPlayer`) : à vérifier

`dzPlayer.getCurrentSong()` marche déjà, dans le monde de la page, via `extension/page-bridge.js`. Pour jouer un mix, il faut une fonction qui charge une liste de titres. On peut aussi ajouter des titres à la file. Ces fonctions sont **à identifier** dans le bundle de Deezer. C'est le plus gros risque technique (§ 9).

### 3.4 ListenBrainz (MetaBrainz) : vérifié, sans clé, données libres

CORS `*`. Limite : 30 requêtes par fenêtre de quelques secondes (en-têtes `X-RateLimit-*`).

| Point d'accès | Rôle | Résultat |
| --- | --- | --- |
| `labs.api.listenbrainz.org/similar-artists/json?artist_mbids=…&algorithm=session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30` | 100 artistes similaires, calculés sur les sessions d'écoute, avec un score | GIMS : Stromae, Black M, Niska, Indila, Orelsan, Dadju… Daft Punk : Nile Rodgers, Gorillaz, Todd Edwards |
| `api.listenbrainz.org/1/lb-radio/artist/{mbid}?mode=easy\|medium\|hard&…` | Enregistrements d'un artiste et de ses similaires, avec leur nombre d'écoutes | OK |
| `api.listenbrainz.org/1/lb-radio/tags?tag=…` | Enregistrements par tag | OK |
| `api.listenbrainz.org/1/metadata/recording/?recording_mbids=…&inc=artist` | Noms, artistes, et liens vers d'autres services, dont **le lien Deezer de l'artiste** | OK |
| `api.listenbrainz.org/1/explore/lb-radio?prompt=…` | Radio par requête libre | **401** : jeton exigé depuis l'afflux de robots d'IA |

Point d'attention : la page « labs » est présentée comme plutôt stable par MetaBrainz, mais d'autres de ses points d'accès ont déjà été fermés à cause du trafic. Le moteur doit tenir si elle disparaît.

### 3.5 MusicBrainz : vérifié, sans clé

`musicbrainz.org/ws/2/…`, CORS `*`. Limite : **1 requête par seconde**, avec un User-Agent identifiable.
- `isrc/{ISRC}` donne l'identifiant de l'enregistrement et de l'artiste. Exemple : Daft Punk → `056e4f3e-…`.
- La recherche d'artiste par nom marche (GIMS → `b2fbd053-…`).
- Les ISRC sont parfois absents côté MusicBrainz : il faut prévoir la recherche par nom en secours.

C'est le pont **Deezer → MusicBrainz → ListenBrainz**. Une seule correspondance par artiste suffit, et elle est mise en cache pour toujours.

### 3.6 Similarité titre par titre, sans clé

Décision du mainteneur (4 décembre 2026) : tout doit rester gratuit et sans clé. **Last.fm est écarté** (clé obligatoire).

La similarité **titre par titre** vient de :
- ListenBrainz labs `similar-recordings/json?recording_mbids=…&algorithm=session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30` : vérifié, CORS `*`, renvoie `recording_name`, `artist_credit_name`, `release_name` (Daft Punk « Harder, Better… » → Justice « D.A.N.C.E. »). Derrière l'option ListenBrainz.
- Le « Mix inspiré par ce titre » de Deezer (`gw-light.php?method=song.getSearchTrackMix`, en lecture seule, avec la session de la page), qui marche sans l'option.

### 3.7 Analyse audio : Essentia.js, plus tard

Modèles TensorFlow.js de l'équipe Essentia (MTG, Université Pompeu Fabra) : humeurs (joyeux, triste, calme, fête), dansabilité, tempo, embeddings. Ils peuvent tourner sur les **extraits publics de 30 s** de Deezer, sans toucher au flux protégé.

Coût : quelques Mo de WebAssembly et de modèles, à mettre dans le paquet (le code distant est interdit sur le Chrome Web Store), plus du calcul dans un worker. À réserver à une V3 pour l'enchaînement par ambiance.

### 3.8 À écarter

- **Spotify** : depuis le 27 novembre 2024, les nouvelles applications n'ont plus accès à Related Artists, Recommendations, Audio Features ni Audio Analysis.
- **AcousticBrainz** : arrêté en 2022.

## 4. Architecture

```
 Signaux ─► Profil ─► Générateurs de candidats ─► Résolution Deezer ─► Classement ─► Re-classement ─► File
   ▲                                                                                                 │
   └──────────────────────────── retour : passé, écouté, coup de cœur, « ne plus » ◄─────────────────┘
```

Tout tourne dans le navigateur. Le module vit dans `src/reco/` (nouveau dossier) et suit les règles anti-casse du projet (une feature isolée, désactivable).

### 4.1 Signaux

| Signal | Source | Poids initial |
| --- | --- | --- |
| Écoute complète (> 80 %) | Journal local (voir plus bas) | +1 |
| Passé en moins de 30 s | Journal local | −1,5 |
| Passé entre 30 s et 80 % | Journal local | −0,3 |
| Coup de cœur | Clic sur le cœur, et l'API Deezer | +3 |
| Ajout à une playlist | Menus Deezer | +2 |
| Réécouté (relancé dans les 7 jours) | Journal local | +1,5 |
| « Ne plus me recommander » | Liste existante (`bd:reco:blocklist`) | Exclusion |

**Le journal d'écoute local est la base de tout.** Il est rempli à chaque changement de titre, à partir de `dzPlayer` : l'identifiant, la durée écoutée, la durée totale, la manière dont le titre s'est arrêté, l'heure, et d'où il a été lancé (mix Better Deezer, Flow, album…). Il ne dépend d'aucune API privée et devient meilleur que l'historique de Deezer au fil des semaines.

Au premier lancement, on l'amorce avec les coups de cœur et l'historique récent de Deezer (§ 3.2).

### 4.2 Profil

Le profil est recalculé à chaque fin de titre, et il est petit :
- **une affinité par artiste**, somme des signaux avec une décroissance de demi-vie 60 jours, plus une composante « long terme » d'une demi-vie de 2 ans, pour ne pas oublier les classiques ;
- **une affinité par tag ou genre** : tags ListenBrainz, genres Deezer ;
- **des préférences d'époque et de popularité** : distribution des années de sortie et des `rank` écoutés ;
- **des profils par contexte** : matin, journée, soir, nuit, et semaine ou week-end, comme des écarts au profil global ;
- **une fatigue** : ce qui a été trop entendu ces 14 derniers jours.

### 4.3 Générateurs de candidats

Plusieurs générateurs, chacun produisant 50 à 200 candidats. On garde la trace de celui qui a proposé chaque titre, pour l'explication et pour l'apprentissage :

| Générateur | Idée | Source |
| --- | --- | --- |
| G1 Similaires proches | Artistes similaires de mes 20 artistes favoris, puis leurs titres phares | Deezer `/related` + `/top`, ListenBrainz `similar-artists` |
| G2 Deuxième cercle | Similaires des similaires, pour la découverte | Idem, à deux niveaux |
| G3 Radios | Radios d'artistes choisis par Deezer | Deezer `/radio` |
| G4 Voisins de titres | Titres similaires à mes coups de cœur récents | Mix inspiré par ce titre de Deezer (`song.getSearchTrackMix`), ListenBrainz `similar-recordings` et `lb-radio` |
| G5 Tags | Mes tags dominants du moment | ListenBrainz `lb-radio/tags` |
| G6 Redécouverte | Titres aimés il y a plus de 6 mois et plus écoutés depuis | Journal local |
| G7 Nouveautés | Sorties récentes de mes artistes | Deezer `/artist/{id}/albums` |

Chaque similarité vient d'au moins deux sources quand c'est possible. **La convergence fait office de vote** : un artiste proposé à la fois par Deezer et par ListenBrainz est plus fiable.

### 4.4 Résolution vers Deezer

Un candidat ListenBrainz (un identifiant d'enregistrement) devient un titre Deezer par cette cascade, chaque étape mise en cache dans IndexedDB :
1. métadonnées ListenBrainz : le lien Deezer de l'artiste, s'il existe ;
2. ISRC via MusicBrainz, puis `/track/isrc:` côté Deezer ;
3. recherche Deezer `artist:"…" track:"…"`, avec une vérification de durée (±3 s).

Un titre absent ou illisible (`readable: false`) est écarté.

### 4.5 Classement

V1 : un score linéaire, lisible et réglable :

```
score = w1·affinité_artiste + w2·affinité_tags + w3·convergence_sources
      + w4·nouveauté(curseur Familier ↔ Découverte) + w5·adéquation_contexte
      + w6·popularité_ajustée − w7·fatigue − w8·déjà_passé
```

Les poids de départ sont fixés à la main. Ensuite, ils apprennent en ligne par une **régression logistique incrémentale** : un titre écouté jusqu'au bout est un exemple positif, un titre passé tôt un exemple négatif. On ajoute de la régularisation et des bornes pour éviter les dérives. Il faut une vingtaine de réactions avant que l'apprentissage ne pèse vraiment.

**Le bandit au-dessus** : chaque générateur (G1 à G7) est un « bras ». Un **échantillonnage de Thompson** sur des lois Bêta (réussites et échecs par générateur, et par contexte) décide de la part de chacun dans le prochain mix. Si G2 ne plaît pas à quelqu'un, il disparaît tout seul de ses mix. S'il plaît, il prend plus de place. C'est l'exploration contrôlée de Spotify, à l'échelle d'une personne.

### 4.6 Re-classement et enchaînement

- **Diversité** : au plus 2 titres par artiste pour 20 titres, et pas deux fois le même artiste d'affilée (re-classement de type MMR).
- **Courbe** : on alterne familier et découverte ; jamais trois découvertes de suite au début d'une session.
- **Enchaînement**, en V3 : des transitions douces en tempo et en énergie, avec Essentia.js.
- **Filtres** : la liste « Ne plus me recommander », l'option « Masquer les titres explicites », les titres déjà dans la file.

### 4.7 Lecture et retour

Le mix est chargé dans la file de Deezer (§ 3.3), par lots de 20 titres renouvelés en fin de file, ce qui laisse le moteur s'adapter en cours de session. Chaque fin de titre alimente le journal, le profil, les poids et le bandit.

## 5. Données et stockage

- **IndexedDB**, base `better-deezer-reco` :
  - le journal (environ 100 octets par écoute, donc 4 Mo pour 40 000 écoutes) ;
  - le cache des API, avec une durée de vie : 30 jours pour les similaires, toujours pour les correspondances d'identifiants ;
  - le profil et les poids.
- Rien ne part ailleurs que vers les services listés ci-dessous. Pas de compte Better Deezer, pas de serveur.
- **Export et import** du profil en JSON depuis les réglages, et un bouton « Tout effacer ».

## 6. Expérience

- **Accueil** : une carte « Mix Better Deezer » en tête, avec trois variantes : *Pour toi*, *Découverte*, *Redécouverte*.
- **Bouton « Lancer un mix depuis ce titre / cet artiste »** dans les menus.
- **« Pourquoi ce titre ? »** dans la vue En écoute, par exemple : « Proche de Niska et Dadju, que tu écoutes souvent le soir · trouvé par Deezer et ListenBrainz ».
- **Réglages › Recommandations** :
  - le curseur Familier ↔ Découverte, qui existe déjà ;
  - les sources, chacune avec un interrupteur : Deezer (toujours), ListenBrainz ;
  - un tableau de bord : taux de passage, découvertes aimées, artistes favoris du moment ;
  - le contrôle des données (export, effacement).
- **Démarrage à froid** : si le journal est vide, on propose de choisir 3 artistes, et on amorce avec les coups de cœur Deezer.

## 7. Évaluation

1. **Hors ligne, sur son propre historique** : on cache les 2 dernières semaines du journal, on génère un mix avec le reste, puis on mesure la part des titres réellement écoutés et aimés qui ressortent dans les 50 premiers (*recall@50*) et leur rang (*NDCG*). Un script `npm run reco:eval` sur un journal exporté.
2. **En ligne** : le tableau de bord compare le mix Better Deezer et le Flow chez la même personne : taux de passage, écoutes complètes, coups de cœur pour 100 titres.
3. **Comparaisons A/B locales** : un réglage caché alterne deux versions du classement d'une session à l'autre.

## 8. Contraintes

- **Vie privée** :
  - Deezer : rien de nouveau.
  - ListenBrainz et MusicBrainz : des noms d'artistes, des identifiants et des ISRC, sans identifiant de l'utilisateur. Option activée par défaut ? À trancher (§ 10).
  - Mettre à jour `docs/privacy.md` et `docs/confidentialite.md`.
- **Chrome Web Store** :
  - déclarer les nouveaux hôtes. Les content scripts appellent ces API sans nouvelle permission, puisque leur CORS est ouvert, mais la déclaration « Website content » doit citer ListenBrainz et MusicBrainz ;
  - pas de code distant : Essentia.js et ses modèles dans le paquet.
- **Débits** : une file de requêtes par hôte (MusicBrainz 1/s, ListenBrainz selon ses en-têtes, Deezer environ 50 requêtes par 5 s **à vérifier**), avec un recul exponentiel.
- **Anti-casse** :
  - toutes les fonctions de Deezer passent par un adaptateur unique (`src/reco/deezer.js`) ;
  - si la lecture dans la file casse, repli sur l'ouverture d'une page « Mix » listant les titres ;
  - tests de fumée avec des réponses d'API enregistrées.

## 9. Risques

| Risque | Probabilité | Parade |
| --- | --- | --- |
| Impossible de charger une file de lecture via `dzPlayer` | Moyenne | Page Mix avec bouton « Tout lire » qui crée une playlist privée sur demande explicite |
| La page labs de ListenBrainz ferme ou exige un jeton | Moyenne | Deezer `/related` suffit pour G1 et G2 ; ListenBrainz devient un bonus |
| L'API privée de Deezer change | Haute à terme | Le journal local suffit après quelques jours ; l'amorçage passe par `/user/{id}/tracks` |
| Rap français et catalogues locaux mal couverts par MetaBrainz | Moyenne | Pondérer les sources par convergence ; Deezer reste la base |
| Démarrage à froid décevant | Haute les premiers jours | Choix de 3 artistes, coups de cœur Deezer, et des mix « artiste » qui marchent dès le premier jour |

## 10. Décisions à prendre

1. ListenBrainz et MusicBrainz **activés par défaut** (meilleur résultat dès l'installation) ou **sur demande** (plus prudent pour la vie privée) ?
2. ~~Créer une clé Last.fm pour le projet ?~~ Écarté : tout doit rester sans clé.
3. Autoriser, sur demande, la création d'une vraie playlist sur le compte Deezer ?

## 11. Feuille de route

| Version | Contenu | Prête quand |
| --- | --- | --- |
| **V0 – fondations** (2-3 j) | Journal d'écoute local ; adaptateur `dzPlayer` (titre en cours, chargement d'une file) ; IndexedDB et cache ; file de requêtes | Le journal se remplit sur 1 jour d'usage et un mix codé en dur se joue |
| **V1 – mix** (4-5 j) | Profil ; G1, G3, G6 (Deezer seul) ; score linéaire ; diversité ; carte d'accueil ; « Pourquoi ce titre ? » | Un mix de 50 titres en moins de 3 s avec le cache, et moins de 40 requêtes |
| **V1.5 – ListenBrainz** (2-3 j) | Pont MusicBrainz ; G2, G4, G5 ; convergence ; réglages des sources ; textes de confidentialité | `recall@50` hors ligne meilleur qu'en V1 |
| **V2 – apprentissage** (3-4 j) | Régression en ligne ; bandit par générateur et contexte ; tableau de bord ; `npm run reco:eval` | Taux de passage en baisse au bout de 2 semaines d'usage |
| **V3 – audio** (5+ j) | Essentia.js sur les extraits ; humeur et énergie ; enchaînement en douceur | Mix « Calme » et « Énergie » jugés cohérents à l'écoute |

## Sources

- API publique Deezer : [developers.deezer.com](https://developers.deezer.com/api), testée directement.
- ListenBrainz : [documentation de l'API](https://listenbrainz.readthedocs.io/en/latest/users/api/core.html), [divers et LB Radio](https://listenbrainz.readthedocs.io/en/latest/users/api/misc.html), [métadonnées](https://listenbrainz.readthedocs.io/en/latest/users/api/metadata.html), [fonctionnement des artistes similaires](https://community.metabrainz.org/t/how-does-similar-artists-work/678642), [stabilité de l'API de similarité](https://community.metabrainz.org/t/stability-of-the-similarity-api/570849), [fermetures liées aux robots d'IA](https://blog.musicbrainz.org/author/ruaok/).
- LB Radio et Troi : [référence des requêtes](https://troi.readthedocs.io/en/latest/lb_radio.html), [dépôt troi](https://github.com/metabrainz/troi-recommendation-playground).
- Spotify : [changements de l'API web, 27 novembre 2024](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api), [TechCrunch](https://techcrunch.com/2024/11/27/spotify-cuts-developer-access-to-several-of-its-recommendation-features).
- Essentia.js : [présentation](https://essentia.upf.edu/essentiajs), [modèles](https://essentia.upf.edu/models.html), [inférence dans le navigateur](https://mtg.github.io/essentia.js/docs/api/tutorial-3.%20Machine%20learning%20inference%20with%20Essentia.js.html), [démos](https://essentia.upf.edu/demos.html).
