import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ENABLE_MENTOR_FOCUS } from '../config/features';
import './LandingPage.css';

function adaptLandingHtmlForFeatureFlags(rawHtml: string): string {
  if (ENABLE_MENTOR_FOCUS) return rawHtml;

  return rawHtml
    .replace(
      'Produtividade.<br>Finanças.<br><span class="accent">IA.</span> Um só lugar.',
      'Produtividade.<br>Finanças.<br><span class="accent">Foco.</span> Um só lugar.'
    )
    .replace(
      /e ter um\s*Mentor IA pessoal da web ao WhatsApp\./g,
      'e conduzir sua rotina com Foco Zen e clareza.'
    )
    .replace(
      'resumo financeiro, Mentor IA e próximas atividades.',
      'resumo financeiro, projetos e próximas atividades.'
    )
    .replace(
      'projetos, agenda, foco, finanças e Mentor IA',
      'projetos, agenda, foco Zen e finanças'
    )
    .replace(
      /<h3>Mentor IA omnicanal — seu consultor 24h<\/h3>\s*<p>Acesse pela plataforma web ou envie um áudio direto pelo WhatsApp\. O Mentor IA pode trabalhar com imagens,\s*PDFs e contexto da sua organização para devolver respostas estratégicas em segundos\.<\/p>\s*<\/div>\s*<div class="feature-badge">Web \+ WhatsApp<\/div>/g,
      '<h3>Agenda, projetos e Modo Foco Zen</h3><p>Organize sua rotina diária, acompanhe projetos e execute blocos profundos com Pomodoro Zen e controle de metas em um ambiente livre de distrações.</p></div><div class="feature-badge">Foco + Rotina</div>'
    )
    .replace(
      '<div class="template-note">Modelo · Importador / IA</div>',
      '<div class="template-note">Modelo · Importador / Finanças</div>'
    )
    .replace(
      /A integração da IA no WhatsApp para anotar\s*meus gastos de rua mudou o jogo!/g,
      'Ver todos os lançamentos e metas financeiras no mesmo painel mudou o jogo!'
    )
    .replace(
      /Um app premium de tarefas, um rastreador financeiro e uma IA omnicanal separados podem/g,
      'Um app premium de tarefas, um gerenciador de projetos e um rastreador financeiro separados podem'
    )
    .replace('<li>Mentor IA</li>', '<li>Projetos, metas e Cofre Familiar</li>')
    .replace('<li>Mentor IA pela web e WhatsApp</li>', '<li>Agenda, Modo Foco Zen e Cofre Familiar</li>')
    .replace(
      /e converse com o Mentor IA\s*pelo WhatsApp\./g,
      'e organize sua rotina e metas no Modo Foco Zen.'
    )
    .replace(
      /<div class="faq-item"><button class="faq-q"><span>Como funciona a IA no WhatsApp\?<\/span><span>\+<\/span><\/button>[\s\S]*?<\/div>\s*<\/div>/g,
      ''
    );
}

export function LandingPage() {
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const [html, setHtml] = useState<string>('');

  useEffect(() => {
    fetch('/assets/landing.html?v=prova-social-20261009')
      .then(res => res.text())
      .then(text => {
        setHtml(adaptLandingHtmlForFeatureFlags(text));
      })
      .catch(err => console.error('Error loading landing page', err));
  }, []);

  useEffect(() => {
    if (!html || !containerRef.current) return;
    
    // Once HTML is injected, we run the extracted scripts manually
    const stage = document.querySelector('.phone-showcase');
    const scene = document.querySelector('.phone-scene');
    const button = document.querySelector('.motion-toggle');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const pointer = window.matchMedia('(hover:hover) and (pointer:fine)');
    
    let paused = false, frame = 0;
    
    if (stage && scene && button) {
      const fit = () => {
        const scale = Math.min(1, stage.clientWidth / 600);
        const height = window.innerWidth <= 680 ? 960 : 835;
        (scene as HTMLElement).style.setProperty('--scene-scale', String(scale));
        (stage as HTMLElement).style.height = `${height * scale}px`;
        (stage as HTMLElement).style.minHeight = `${height * scale}px`;
      };
      
      new ResizeObserver(fit).observe(stage);
      fit();
      
      const reset = () => {
        cancelAnimationFrame(frame);
        (scene as HTMLElement).style.setProperty('--mx', '0px');
        (scene as HTMLElement).style.setProperty('--my', '0px');
      };
      
      const sync = () => {
        stage.classList.toggle('motion-paused', paused || reduced.matches);
        button.setAttribute('aria-pressed', String(paused));
        button.textContent = paused ? '▶ Retomar movimento' : '⏸ Pausar movimento';
        reset();
      };
      
      button.addEventListener('click', () => { paused = !paused; sync(); });
      reduced.addEventListener('change', sync);
      sync();
      
      stage.addEventListener('pointermove', (e: any) => {
        if (paused || reduced.matches || !pointer.matches) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const rect = stage.getBoundingClientRect();
          (scene as HTMLElement).style.setProperty('--mx', `${((e.clientX - rect.left) / rect.width - .5) * 13}px`);
          (scene as HTMLElement).style.setProperty('--my', `${((e.clientY - rect.top) / rect.height - .5) * 10}px`);
        });
      });
      
      stage.addEventListener('pointerleave', reset);
      
      let visible = true;
      const visibility = () => stage.classList.toggle('motion-offscreen', !visible || document.hidden);
      new IntersectionObserver(entries => {
        visible = entries[0].isIntersecting;
        visibility();
      }, { threshold: 0 }).observe(stage);
      document.addEventListener('visibilitychange', visibility);
    }

    const seal = document.querySelector('.guarantee-motion');
    if (seal) {
      const toggle = seal.querySelector('.guarantee-toggle');
      let sealPaused = false, sealVisible = true;
      if (toggle) {
        toggle.addEventListener('click', () => {
          sealPaused = !sealPaused;
          seal.classList.toggle('is-paused', sealPaused);
          toggle.setAttribute('aria-pressed', String(sealPaused));
          const label = sealPaused ? 'Retomar animação do selo' : 'Pausar animação do selo';
          toggle.setAttribute('aria-label', label);
          (toggle as HTMLElement).title = label;
          toggle.textContent = sealPaused ? '▶' : '⏸';
        });
      }
      const updateVisibility = () => seal.classList.toggle('is-offscreen', !sealVisible || document.hidden);
      new IntersectionObserver(entries => {
        sealVisible = entries[0].isIntersecting;
        updateVisibility();
      }, { threshold: 0 }).observe(seal);
      document.addEventListener('visibilitychange', updateVisibility);
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => { 
        if (entry.isIntersecting) { 
          entry.target.classList.add('in'); 
          observer.unobserve(entry.target); 
        } 
      });
    }, { threshold: .12 });
    
    document.querySelectorAll('.reveal').forEach(el => observer.observe(el));

    document.querySelectorAll('.faq-q').forEach(btn => {
      btn.addEventListener('click', () => {
        const item = btn.closest('.faq-item');
        if (!item) return;
        const open = item.classList.contains('open');
        document.querySelectorAll('.faq-item').forEach(i => i.classList.remove('open'));
        if (!open) item.classList.add('open');
      });
    });

    const ctaButtons = document.querySelectorAll('a.btn[href="#oferta"], a.btn[href="#cta-final"], a.btn[data-checkout], a[data-checkout]');
    ctaButtons.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        navigate('/login?intent=checkout');
      });
    });

  }, [html, navigate]);

  useEffect(() => {
    const video = containerRef.current?.querySelector<HTMLVideoElement>('#ecosystem-motion');
    const toggle = containerRef.current?.querySelector<HTMLButtonElement>('.ecosystem-motion-toggle');
    if (!video || !toggle) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let userPaused = reduced.matches;
    let visible = true;
    video.controls = false;
    video.muted = true;
    const updateLabel = () => {
      toggle.textContent = video.paused ? 'Retomar animação' : 'Pausar animação';
      toggle.setAttribute('aria-pressed', String(video.paused));
    };
    const sync = () => {
      if (userPaused || !visible || document.hidden) video.pause();
      else void video.play().catch(updateLabel);
      updateLabel();
    };
    const onToggle = () => { userPaused = !video.paused; sync(); };
    const onPreference = () => { userPaused = reduced.matches; sync(); };
    const observer = new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      sync();
    }, { threshold: 0.05 });
    video.addEventListener('play', updateLabel);
    video.addEventListener('pause', updateLabel);
    toggle.addEventListener('click', onToggle);
    reduced.addEventListener('change', onPreference);
    document.addEventListener('visibilitychange', sync);
    observer.observe(video);
    sync();
    return () => {
      observer.disconnect();
      video.pause();
      video.removeEventListener('play', updateLabel);
      video.removeEventListener('pause', updateLabel);
      toggle.removeEventListener('click', onToggle);
      reduced.removeEventListener('change', onPreference);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [html]);

  return <div ref={containerRef} className="landing-page-container" dangerouslySetInnerHTML={{ __html: html }} />;
}
