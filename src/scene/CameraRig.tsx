import { useFrame, useThree } from '@react-three/fiber'
import gsap from 'gsap'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { type PerspectiveCamera } from 'three'
import {
  applyPose,
  blendPose,
  copyPose,
  emptyPose,
  moveDuration,
  nextStopIndex,
  type StopTransform,
} from '@/lib/stops'
import { moonViewRequested, stopParamIndex } from '@/lib/viewMode'
import { CAMERA_STOPS } from '@/config/cameraStops'
import { useInteraction } from '@/state/interaction'
import { LOOK_EPSILON_DEG } from '@/config/lookAround'
import { approachYaw, lookYaw, orbitPose } from '@/lib/lookAround'
import { reducedMotion } from '@/lib/clock'
import { useTelescopeExcursion } from '@/scene/useTelescopeExcursion'
import { useTourInput } from '@/scene/useTourInput'

/** Le tour relie directement les poses des arrêts avec un seul tween (#115). */
const MOVE_EASE = 'power3.inOut'

interface CameraRigProps {
  stops: StopTransform[]
  /**
   * Le rayon d'orbite de chaque arrêt, dans l'ordre du tour — la profondeur de
   * son sujet, ou `0` s'il refuse le regard (voir `resolveLookPivots`).
   *
   * Passé en propriété comme `moon`, et résolu au même endroit que les ancres
   * de bulles : les deux lisent le MÊME sujet, et la résolution ne dépend que
   * du graphe et des caméras du `.glb`, tous deux figés après le chargement.
   */
  pivots: number[]
  /**
   * La pose d'arrivée de l'excursion du télescope — `CameraStop_TelescopeMoon`,
   * lue dans le `.glb` mais **hors tour** (#113).
   *
   * Passée en propriété plutôt que reprise dans `stops`, parce que c'est la
   * seule façon de dire qu'elle n'est PAS une étape : tant qu'elle fermait le
   * tableau, l'excursion la prenait par `stops[stops.length - 1]` et suivait
   * donc l'ORDRE du tour. Réordonner `CAMERA_STOPS` — geste que le fichier
   * encourage explicitement — repointait l'excursion sur un autre objet, sans
   * erreur et sans avertissement.
   *
   * `null` si la caméra manque au `.glb` : `readStopTransform()` a déjà crié,
   * et le télescope se contente alors de ne pas décoller.
   */
  moon: StopTransform | null
}

export function CameraRig({ stops, moon, pivots }: CameraRigProps) {
  const camera = useThree((s) => s.camera) as PerspectiveCamera
  const glDom = useThree((s) => s.gl.domElement)

  /**
   * La pose que le tour affiche — LA source de vérité du rendu, et la seule.
   *
   * Elle remplace `pos.p`, une position continue sur la POLYLIGNE des arrêts.
   * Ce nombre mélangeait deux choses : *où est la caméra* et *quel chemin elle
   * suit*. Tant qu'elles étaient la même variable, tout déplacement était
   * forcément un déplacement LE LONG DU TOUR — c'est pour ça qu'un clic de menu
   * rembobinait la pièce, et pourquoi le vol direct de #113 n'a pu exister
   * qu'en sortant de la variable le temps du vol, avec un second moteur.
   * Une pose ne dit que le premier des deux, donc n'importe quel couple
   * (départ, arrivée) devient exprimable.
   */
  const pose = useRef(emptyPose()).current

  /**
   * Le regard autour du sujet (2026-08-25) — **composé au moment d'écrire, et
   * jamais fondu dans `pose`**.
   *
   * `pose` est la pose que Blender a autorisée, et la seule source de vérité du
   * rendu (#115). Y ajouter l'orbite la ferait dériver à chaque mouvement de
   * souris : le mouvement suivant partirait d'un ailleurs que personne n'a
   * composé, le retour du télescope viserait à côté, et rien ne le dirait.
   * L'orbite vit donc dans une pose de brouillon, recalculée par image à partir
   * de la vraie.
   */
  const looked = useRef(emptyPose()).current
  /** L'angle courant, en degrés. Il rejoint sa cible par lissage, et sa cible
   *  est 0 dès qu'on n'est plus à l'arrêt : le regard se déroule tout seul au
   *  départ d'un mouvement, sans qu'on ait à l'annuler. */
  const yaw = useRef(0)
  /** La position horizontale du curseur, de −1 (bord gauche) à +1. `null` tant
   *  que la souris n'a pas bougé — un tactile, un clavier, une capture. */
  const cursorX = useRef<number | null>(null)
  const from = useRef(emptyPose()).current
  const targetIndex = useRef(0)
  const move = useRef<gsap.core.Tween | null>(null)

  const stopTourMove = useCallback(() => {
    move.current?.kill()
    move.current = null
  }, [])

  // Un pas, un bouclage ou un saut de menu empruntent la même trajectoire
  // directe. La distance, la rotation et le champ déterminent la durée.
  const moveToIndex = useCallback(
    (index: number) => {
      const clamped = Math.min(Math.max(index, 0), stops.length - 1)
      const to = stops[clamped]
      if (!to) return
      if (clamped === targetIndex.current && !move.current) return

      move.current?.kill()
      copyPose(from, pose)
      targetIndex.current = clamped

      const store = useInteraction.getState()
      store.setPhase('touring')
      // L'item du menu s'allume au DÉPART, pas à l'arrivée.
      store.setStopIndex(clamped)

      const t = { v: 0 }
      move.current = gsap.to(t, {
        v: 1,
        duration: moveDuration(from, to),
        ease: MOVE_EASE,
        onUpdate: () => blendPose(pose, from, to, t.v),
        onComplete: () => {
          move.current = null
          // Exactement la pose autorisée par Blender, sans reste d'interpolation.
          copyPose(pose, to)
          useInteraction.getState().setPhase('parked')
          // Rien n'est réarmé ici, et c'est le cœur de #116 : le détecteur
          // reprenait la main à la fin de la course, ce qui permettait au geste
          // EN COURS de tirer un pas de plus.
        },
      })
    },
    [stops, from, pose],
  )

  const stepBy = useCallback(
    (dir: 1 | -1) => {
      const next = nextStopIndex(targetIndex.current, dir, stops.length)
      if (next === null) return
      moveToIndex(next)
    },
    [moveToIndex, stops.length],
  )

  useTourInput(glDom, stops.length > 0, stepBy)

  /**
   * Le curseur, en fraction de la demi-largeur du cadre (−1 à gauche, +1 à
   * droite). Écouté sur la fenêtre plutôt que sur la scène : le regard doit
   * répondre même quand le curseur passe au-dessus d'une bulle ou de la barre
   * de menu, qui couvrent une bonne part de l'écran et ne sont pas des
   * obstacles au regard.
   *
   * `pointermove` et non `mousemove` : un stylet et un doigt le déclenchent
   * aussi, et un doigt qui traîne sur l'écran est un geste de regard tout à
   * fait légitime.
   */
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      cursorX.current = (e.clientX / window.innerWidth) * 2 - 1
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => window.removeEventListener('pointermove', onMove)
  }, [])

  // --- Placement initial (+ deep link ?stop=) : instantané, déterministe ---------------
  //
  // La phase compte autant que la pose. Elle démarre à TOURING et ne passait à
  // PARKED que par l'`onComplete` d'un tween — or le placement initial n'en
  // lance aucun. Un visiteur arrivait donc sur Accueil en phase TOURING, où
  // aucune bulle ne s'affiche : la phrase d'ouverture, « faites défiler pour
  // commencer la visite », restait invisible jusqu'au premier défilement…
  // qui quitte justement Accueil. Seul `?stop=` passait PARKED, ce qui rendait
  // le bug invisible à toutes les captures de la boucle de comparaison.
  //
  // **Effet de MISE EN PAGE, et c'est la moitié d'une correction** (voir
  // `ReadyGate`) : un effet passif s'exécute après la peinture de sa propre
  // validation, si bien qu'une image pouvait être dessinée — et découverte par
  // le fondu du préchargeur — avec la caméra par défaut de R3F, à l'origine,
  // face au fond de la pièce. Ici le placement est synchrone, avant toute
  // image de cette validation ; `ReadyGate` se charge de l'autre moitié, qui
  // est de n'annoncer la découverte qu'une fois cette image DESSINÉE.
  useLayoutEffect(() => {
    if (stops.length === 0) return
    // La VUE LUNE (#97) : `?stop=moon` pose la caméra sur le transform authoré
    // de `CameraStop_TelescopeMoon`, lune détaillée visible — l'état que la
    // référence `moon.png` décrit. SANS `TELESCOPE_FOV_PAD` : le pad est une
    // décision d'UX du viseur (du ciel autour, de la place pour le masque), la
    // référence est le cadrage Blender, lune bord à bord. Le tour est garé sur
    // Telescope, dont la lune est une feature (#113) : un défilement en repart.
    if (moonViewRequested() && moon) {
      const telescopeIndex = Math.max(
        CAMERA_STOPS.findIndex((s) => s.label === 'Telescope'),
        0,
      )
      targetIndex.current = telescopeIndex
      copyPose(pose, moon)
      applyPose(camera, pose, glDom.clientWidth)
      const store = useInteraction.getState()
      store.setStopIndex(telescopeIndex)
      store.setPhase('parked')
      store.showDetailedMoon(true)
      return
    }
    const target = stopParamIndex()
    const clamped = Math.min(Math.max(target ?? 0, 0), stops.length - 1)
    targetIndex.current = clamped
    // Posée, pas jouée : un lien profond doit être déterministe, c'est ce qui
    // rend les captures de la boucle de comparaison reproductibles.
    const stop = stops[clamped]
    if (stop) {
      copyPose(pose, stop)
      applyPose(camera, pose, glDom.clientWidth)
    }
    useInteraction.getState().setStopIndex(clamped)
    useInteraction.getState().setPhase('parked')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stops, moon, camera])

  const returning = useTelescopeExcursion(
    camera,
    stops.length > 0 ? moon : null,
    pose,
    stopTourMove,
  )

  // --- Per-frame: ONE camera write, owned by the current phase ------------------------
  useFrame(() => {
    if (stops.length === 0) return
    const { phase, consumeStopRequest } = useInteraction.getState()

    // HUD-requested jumps (stop rail clicks).
    // Les sauts — barre de menu, rail du HUD — vont DROIT au but. Un pas de
    // molette ou de flèche continue de suivre le parcours, ce qui revient au
    // même sur un segment : entre deux arrêts voisins, la polyligne EST la
    // droite.
    const requested = consumeStopRequest()
    if (requested !== null && (phase === 'touring' || phase === 'parked')) {
      moveToIndex(requested)
    }

    // La sonde est écrite AVANT les sorties anticipées, sinon elle se fige à
    // l'état d'avant pendant tout ce qui ne passe pas par la boucle du tour —
    // un vol direct, une excursion — et raconte que rien ne bouge au moment
    // précis où on la lit pour savoir ce qui bouge. Mesuré : elle annonçait
    // encore l'arrêt de départ pendant les 1,6 s d'un saut.
    if (import.meta.env.DEV) {
      ;(window as unknown as Record<string, unknown>).__rigDebug = {
        target: targetIndex.current,
        hfov: +pose.hfov.toFixed(2),
        phase,
        moving: !!move.current,
        // Le regard autour du sujet : l'angle courant et la position qu'il
        // donne. Sans la position, vérifier qu'un arrêt REFUSE le regard
        // demanderait de comparer des captures à l'œil — or l'absence de
        // mouvement est exactement ce qu'une image ne montre pas.
        yaw: +yaw.current.toFixed(3),
        pos: [
          +camera.position.x.toFixed(4),
          +camera.position.y.toFixed(4),
          +camera.position.z.toFixed(4),
        ],
      }
    }

    // PANEL_OPEN / TELESCOPE own the camera (frozen or excursion tween).
    if (phase === 'panel' || phase === 'telescope' || returning.current) return

    // Le regard autour du sujet (2026-08-25).
    //
    // **La coupure sous « mouvement réduit » est la PREMIÈRE chose évaluée**,
    // exactement comme la boucle du chat. Un élément qui suit le curseur bouge
    // à chaque mouvement de souris, pour n'importe quelle raison : c'est le cas
    // d'école de ce que le réglage vise. Et c'est aussi ce qui garde la boucle
    // de comparaison déterministe, puisqu'elle capture en mouvement réduit.
    //
    // La cible est 0 partout ailleurs qu'à l'arrêt : le regard se DÉROULE au
    // départ d'un mouvement au lieu d'être coupé net, et il n'y a donc rien à
    // annuler quelque part.
    const radius = pivots[targetIndex.current] ?? 0
    const target =
      phase === 'parked' && !move.current && radius > 0 && !reducedMotion()
        ? lookYaw(cursorX.current ?? 0, pose.hfov)
        : 0
    yaw.current = approachYaw(yaw.current, target)

    // UNE écriture de caméra par image, depuis LA pose. Le mouvement, lui, ne
    // touche jamais la caméra : il ne fait que déplacer la pose.
    //
    // Le regard se compose ICI et ne rentre jamais dans `pose` : celle-ci
    // reste la pose que Blender a autorisée. L'y fondre la ferait dériver à
    // chaque mouvement de souris, et le mouvement suivant partirait d'un
    // ailleurs que personne n'a composé.
    // La largeur en pixels de la fenêtre, et pas seulement son rapport : la
    // règle de la colonne lisible du CV se mesure en pixels de texte, pas en
    // proportions. `applyPose` est le seul endroit qui convertit un champ en
    // `camera.fov`, et il l'a maintenant en argument obligatoire — le
    // compilateur a désigné les quatre appels le jour où elle est arrivée.
    const widthPx = glDom.clientWidth
    if (Math.abs(yaw.current) < LOOK_EPSILON_DEG) {
      applyPose(camera, pose, widthPx)
    } else {
      applyPose(camera, orbitPose(looked, pose, radius, yaw.current), widthPx)
    }
  })

  return null
}
