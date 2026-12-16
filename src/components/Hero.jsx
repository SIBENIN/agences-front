import React from 'react';

/**
 * Bandeau d'accueil : une grande photographie en fond, voilée de bleu, et le
 * titre du dispositif par-dessus.
 */
export default function Hero() {
  return (
    <section className="hero">
      {/* WebP d'abord, JPEG pour les navigateurs qui l'ignorent. L'image est
          décorative : le titre porte le sens du bandeau. */}
      <picture className="hero__fond" aria-hidden="true">
        <source srcSet="/assets/home.webp" type="image/webp" />
        <img
          className="hero__photo"
          src="/assets/home.jpg"
          width="1400"
          height="933"
          alt=""
          loading="eager"
          decoding="async"
        />
      </picture>
      <div className="hero__voile" aria-hidden="true"></div>

      <div className="hero__inner">
        <h1 className="hero__title hero-anim">
          La licence de votre <span className="hero__title-accent">agence de voyage</span>
        </h1>
        <div className="hero__description hero-anim hero-anim-2">
          <p>
            Vous organisez ou vendez des voyages, des circuits ou des séjours au Bénin, en agence ou en
            ligne ? La licence est obligatoire.
          </p>
          <p>
            Agences billettistes, réceptives, tour-opérateurs ou conciergeries : faites votre demande
            entièrement en ligne. Vous joignez vos pièces justificatives et vous recevez un numéro de
            suivi pour connaître l'avancement de votre dossier.
          </p>
          <p>Régularisez votre situation avant le 31 décembre 2026.</p>
        </div>
      </div>
    </section>
  );
}
