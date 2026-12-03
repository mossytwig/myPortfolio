import { useEffect, useRef } from 'react'
import { feedWheel, idleGesture } from '@/lib/gesture'
import { useInteraction } from '@/state/interaction'

/** Route les événements natifs du tour vers le dialogue, un pas ou une sortie. */
export function useTourInput(glDom: HTMLElement, enabled: boolean, stepBy: (dir: 1 | -1) => void) {
  // L'état du détecteur de geste. Il vit dans une ref parce qu'il change
  // plusieurs fois par image et ne doit rien re-rendre ; la RÈGLE, elle, est
  // dans `lib/gesture.ts`, pure et testée (#116).
  const gesture = useRef(idleGesture())

  useEffect(() => {
    if (!enabled) return
    const stage = glDom.closest('.stage') ?? glDom.parentElement ?? glDom
    const store = useInteraction.getState

    /**
     * Un geste vers l'AVANT : le dialogue d'abord, le tour ensuite (#122).
     *
     * C'est ici que « N phrases = N gestes » se joue. `advanceDialogue` rend
     * `exhausted` quand il n'avait plus rien à dire, et c'est le MÊME geste qui
     * enchaîne alors sur l'arrêt suivant — pas le suivant. Sans ça, un arrêt
     * d'une seule phrase, comme l'accueil, coûterait deux gestes pour être
     * quitté, et ce serait la première impression du site.
     *
     * Seulement vers l'avant : reculer est une intention de retour, pas de
     * lecture, et doit rendre la main au tour tout de suite.
     *
     * Seulement à l'ARRÊT : pendant une course, on est déjà en train de presser
     * le pas, et arbitrer le dialogue d'un arrêt où l'on n'est pas encore n'aurait
     * pas de sens.
     */
    function advanceOrStep() {
      if (store().phase !== 'parked') {
        stepBy(1)
        return
      }
      if (store().advanceDialogue() === 'exhausted') stepBy(1)
    }

    /**
     * **LE TOUR NE BOUGE PAS TANT QUE L'INTRO PARLE** (2026-09-07).
     *
     * Le geste de saut est consommé par `IntroClock`, en capture, avant
     * d'arriver ici — mais un geste, ce n'est pas un événement, c'en est dix.
     * Le premier coupait l'intro, et les neuf suivants, que l'intro ne
     * reconnaissait plus comme un saut puisqu'elle était finie, nourrissaient
     * le détecteur et faisaient un pas. Mesuré sur téléphone : un seul balayage
     * coupait l'intro ET partait à Desk, si bien qu'en sautant l'intro on ne
     * voyait jamais la phrase d'accueil — la première impression du site.
     *
     * Le repère est `introReleased`, celui-là même qui laisse la bulle parler :
     * la molette et le doigt rendent la main au tour quand l'accueil a fini de
     * dire ce qu'il avait à dire. Les flèches, elles, traversent toujours le
     * tour — c'est la règle du geste de saut, et elle ne change pas.
     */
    const introSpeaking = () => !store().introReleased

    const onWheel = (e: WheelEvent) => {
      // Panels own their wheel natively — never intercept it.
      if (e.target instanceof Element && e.target.closest('.panel')) return
      const { phase } = store()
      if (phase !== 'touring' && phase !== 'parked') return
      if (introSpeaking()) {
        e.preventDefault()
        return
      }
      e.preventDefault()

      // `deltaMode === 1` compte en LIGNES, pas en pixels : une molette de
      // souris classique. 16 px par ligne la ramène dans la même unité que le
      // trackpad, sans quoi le seuil voudrait dire deux choses différentes
      // selon le périphérique.
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      const out = feedWheel(gesture.current, delta, performance.now())
      gesture.current = out.state

      if (import.meta.env.DEV) {
        const w = window as unknown as { __wheelLog?: unknown[] }
        w.__wheelLog ??= []
        w.__wheelLog.push({ delta, step: out.step, ...out.state })
        if (w.__wheelLog.length > 50) w.__wheelLog.shift()
      }

      if (out.step === 1) advanceOrStep()
      else if (out.step === -1) stepBy(-1)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const { phase, closePanel, exitTelescope } = store()
      if (e.key === 'Escape') {
        if (phase === 'panel') closePanel()
        if (phase === 'telescope') exitTelescope()
        return
      }
      // La barre de menu possède ses flèches (focus glissant d'un item à
      // l'autre) — pendant clavier de la règle `.panel` de la molette : chaque
      // surface qui a une navigation interne la garde pour elle. Le HUD `?debug`
      // est de celles-là depuis qu'il choisit l'arrêt dans une liste déroulante,
      // où ↑↓ changent l'option : sans cette ligne, la même touche déplacerait
      // AUSSI la caméra d'un arrêt.
      if (e.target instanceof Element && e.target.closest('.menu, .hud')) return
      if (phase !== 'touring' && phase !== 'parked') return
      const forward = ['ArrowDown', 'ArrowRight', 'PageDown'].includes(e.key)
      const backward = ['ArrowUp', 'ArrowLeft', 'PageUp'].includes(e.key)
      if (!forward && !backward) return
      e.preventDefault()
      stepBy(forward ? 1 : -1)
    }

    /**
     * **La scène d'abord, le dialogue sinon.** Un clic qui vise un objet
     * interactif lui appartient — le télescope décolle, un dossier s'envole —
     * et n'avance rien. Partout ailleurs, il fait parler l'arrêt.
     *
     * Les deux survols sont déjà calculés par ceux qui en ont besoin
     * (`telescopeHovered` par un raycast par mouvement de pointeur,
     * `folderHovered` par la commode) : on les LIT, on ne les recalcule pas.
     * Refaire le raycast ici, ce serait deux réponses possibles à « qu'y a-t-il
     * sous le curseur », et un clic qui ferait les deux choses ou aucune.
     */
    const onClick = (e: MouseEvent) => {
      // Le HUD est exclu au même titre que le panneau et la barre : ses boutons
      // vivent dans `.stage`, donc un clic dessus faisait AUSSI parler l'arrêt
      // — et sur la dernière phrase d'un dialogue, « faire parler » veut dire
      // passer à l'arrêt suivant. Mesuré : ouvrir la fiche projet depuis
      // Bookshelf laissait la caméra sur Cat. Sa racine ne prend aucun
      // événement, donc `closest` ne peut désigner que ses îles interactives.
      // Le lien de téléchargement appartient aussi à sa surface, le CV.
      if (e.target instanceof Element && e.target.closest('.panel, .menu, .hud, .cv')) return
      const { phase, telescopeHovered, folderHovered } = store()
      if (phase !== 'touring' && phase !== 'parked') return
      if (telescopeHovered || folderHovered) return
      advanceOrStep()
    }

    /**
     * **LE BALAYAGE TACTILE PASSE PAR LE MÊME DÉTECTEUR** (2026-09-07).
     *
     * Sur téléphone il n'y a pas de molette, et rien d'autre n'écoutait : le
     * tour n'avançait pas d'un arrêt, ce qui rendait le site inutilisable. Le
     * doigt n'apporte pourtant aucune règle nouvelle — un balayage est un
     * geste, il vaut un pas, et il doit faire parler la bulle avant de changer
     * d'arrêt exactement comme la molette. On lui donne donc des deltas et on
     * laisse `feedWheel` décider.
     *
     * Le signe suit le déplacement du CONTENU, pas du doigt : remonter le doigt
     * fait monter la page, donc avance dans le tour — c'est `dernier − courant`.
     *
     * Le doigt n'a pas d'inertie ici : le navigateur n'émet pas d'événements
     * après le lever, donc le silence qui clôt le geste vient tout seul. Deux
     * doigts sont laissés au navigateur, qui n'en fera rien puisque le canvas
     * porte `touch-action: none` — mais les compter reviendrait à additionner
     * deux courses en une.
     *
     * Aucun `preventDefault` : le canvas le dit déjà en CSS, et un
     * `preventDefault` sur le tactile empêcherait le `click` de synthèse qui
     * suit une TAPE — or la tape est ce qui fait avancer le dialogue au doigt.
     */
    let touchY: number | null = null
    const onTouchStart = (e: TouchEvent) => {
      if (e.target instanceof Element && e.target.closest('.panel, .menu, .hud')) return
      touchY = e.touches.length === 1 ? e.touches[0].clientY : null
    }
    const onTouchMove = (e: TouchEvent) => {
      if (touchY === null || e.touches.length !== 1) return
      const { phase } = store()
      if (phase !== 'touring' && phase !== 'parked') return
      if (introSpeaking()) return
      const y = e.touches[0].clientY
      const out = feedWheel(gesture.current, touchY - y, performance.now())
      touchY = y
      gesture.current = out.state
      if (out.step === 1) advanceOrStep()
      else if (out.step === -1) stepBy(-1)
    }
    const onTouchEnd = () => {
      touchY = null
    }

    // En bouillonnement : IntroClock capture sur window, et la molette native
    // de CvScreen peut s'arrêter dans le CV avant de remonter à .stage.
    stage.addEventListener('click', onClick as EventListener)
    stage.addEventListener('wheel', onWheel as EventListener, { passive: false })
    stage.addEventListener('touchstart', onTouchStart as EventListener, { passive: true })
    stage.addEventListener('touchmove', onTouchMove as EventListener, { passive: true })
    stage.addEventListener('touchend', onTouchEnd)
    stage.addEventListener('touchcancel', onTouchEnd)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      stage.removeEventListener('touchstart', onTouchStart as EventListener)
      stage.removeEventListener('touchmove', onTouchMove as EventListener)
      stage.removeEventListener('touchend', onTouchEnd)
      stage.removeEventListener('touchcancel', onTouchEnd)
      stage.removeEventListener('click', onClick as EventListener)
      stage.removeEventListener('wheel', onWheel as EventListener)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [glDom, enabled, stepBy])
}
