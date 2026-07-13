# LACUNA // DOBRA

Um score-attack orbital original para navegador. Em vez de atirar, o jogador fixa singularidades, curva a própria trajetória e fecha polígonos com o rastro para colapsar tudo que ficou dentro.

## Jogar

* Mova o cursor para guiar o cometa.
* Segure o botão principal para criar uma dobra orbital.
* Cruze ou feche o rastro para provocar um colapso.
* Use `Espaço` ou o botão FASE para atravessar perigo.
* Use `P` ou `Esc` para pausar.

O jogo também possui controles dedicados para toque.

## Engenharia

* Simulação determinística com timestep fixo de 60 Hz.
* Canvas 2D responsivo com câmera adaptativa, orçamento de pixels e suporte a DPR.
* Detecção de auto-interseção, extração de polígonos e colisão círculo-polígono.
* Áudio procedural em WebAudio, sem samples ou assets externos.
* Cinco arquétipos de inimigo, chefe, upgrades e progressão de ameaça.
* Persistência local de recorde, mute e número de tentativas.
* Suporte a `prefers-reduced-motion`, teclado, mouse e Pointer Events.

## Desenvolvimento

Requer Node.js `>=22.13.0`.

```bash
npm install
npm run dev
npm run build
node --test tests/rendered-html.test.mjs
```

## Aviso

Este projeto foi gerado por inteligência artificial.
Modelo GPT-5.6 Sol.
