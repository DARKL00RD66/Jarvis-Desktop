# Jarvis 1.0 — critérios de produto e comportamento

Este documento registra decisões de produto que devem orientar a implementação da versão 1.0. Ele complementa o roadmap em `project-progress.md` e os detalhes técnicos em `desktop-control.md`. Em caso de dúvida de implementação, estes critérios definem o comportamento esperado; limitações ainda não implementadas devem ser identificadas claramente, nunca simuladas.

## 1. Identidade e comunicação

Jarvis deve se comportar como um assistente de desktop inteligente, objetivo e natural, com personalidade consistente inspirada no estilo de um assistente tecnológico sofisticado. Não deve imitar a voz de um ator específico.

### Voz obrigatória nas respostas

- A experiência de resposta do Jarvis deve incluir **fala sintetizada**, além do texto exibido na interface. A voz não é apenas um recurso de reconhecimento de comandos: Jarvis também deve falar suas respostas.
- Respostas conversacionais e atualizações relevantes durante tarefas devem poder ser ouvidas. Mensagens técnicas muito frequentes podem ser agrupadas para evitar fala excessiva, sem ocultar informações importantes.
- A reprodução deve usar uma voz natural e inteligível, com ritmo e entonação adequados; evitar leitura mecânica de markdown, código, URLs longas ou conteúdo visual irrelevante.
- O usuário deve poder interromper a fala imediatamente, pausar/retomar e ativar/desativar a reprodução por controle visível.
- Volume e voz selecionada devem ser configuráveis. A preferência deve persistir entre sessões.
- A interface deve distinguir resposta gerada, áudio em reprodução, fala interrompida e falha de síntese. Se a síntese falhar ou estiver indisponível, o texto continua visível e Jarvis informa a limitação sem afirmar que falou.
- O reconhecimento de voz e a palavra de ativação são recursos separados da síntese de voz. Ambos devem poder ser configurados sem confundir microfone com saída de áudio.
- A voz deve funcionar em conversas comuns e também durante a execução de tarefas, respeitando os controles de interrupção e cancelamento.

**Critério de aceite:** em uma instalação funcional, enviar uma pergunta por texto deve produzir resposta textual e reprodução falada; enviar uma pergunta por voz deve igualmente resultar em resposta falada. O usuário consegue interromper a fala e desligar/ligar a saída de voz pelas configurações. Esses fluxos precisam ser testados no Windows 10 real antes de declarar a experiência validada.

## 2. Controle do computador

- Jarvis atua na sessão interativa já aberta do usuário no Windows 10. Não deve exigir uma segunda conta, desktop virtual separado ou software de acesso remoto.
- Deve conseguir, dentro dos limites de segurança, abrir e alternar aplicativos, observar a janela solicitada, localizar controles, preencher campos, clicar, digitar e trabalhar com arquivos e pastas.
- Deve preferir Windows UI Automation (UIA) e padrões semânticos de controles. Captura de tela e interação visual são alternativas quando a interface não expõe metadados suficientes.
- A observação da tela é sob demanda, vinculada à tarefa. Não manter vigilância, gravação ou captura contínua em segundo plano.
- O usuário pode continuar usando o computador, mas a versão 1.0 não deve prometer controle simultâneo independente do mesmo mouse, teclado ou foco. Jarvis deve mostrar claramente quando está controlando a área de trabalho e disponibilizar parada imediata.
- Se um aplicativo não expuser controles acessíveis ou bloquear a automação, Jarvis deve explicar a limitação e pedir uma alternativa, em vez de fingir que a ação funcionou.

## 3. Execução de tarefas completas

- O usuário deve poder pedir um objetivo em linguagem natural, sem precisar decompor tudo em comandos técnicos.
- Jarvis planeja a tarefa, executa uma ação nativa limitada por vez, aguarda o resultado, verifica o estado e então decide a próxima ação.
- O plano pode ser ajustado diante de erros, mudanças de tela ou resultados inesperados.
- Tarefas podem atravessar vários aplicativos, mantendo contexto e verificando os resultados entre etapas.
- Jarvis deve informar progresso com base em ações observáveis. Não inventar percentuais, etapas concluídas ou resultados.
- Antes de dizer que terminou, deve verificar o resultado quando houver um meio confiável de fazê-lo. Caso contrário, deve dizer que não conseguiu confirmar.

## 4. Confirmações e segurança

Exigir confirmação explícita antes de ações sensíveis ou potencialmente destrutivas, incluindo apagar ou sobrescrever arquivos, enviar mensagens, submeter formulários, realizar compras, alterar configurações de segurança ou executar operações com privilégios elevados.

- Mostrar ao usuário uma descrição clara da ação e do alvo antes da confirmação.
- Não executar comandos arbitrários de shell, PowerShell ou terminal fornecidos pelo modelo como atalho para controlar o computador.
- Restringir operações nativas a uma lista permitida, validar parâmetros, limitar tamanho e duração e revalidar a janela/controle antes da ação.
- Cancelamento deve interromper o fluxo, invalidar trabalho pendente e impedir novas ações até nova autorização.
- Não coletar senhas, códigos de autenticação ou conteúdo de campos protegidos. Não expor dados privados desnecessários no contexto do modelo.
- Não esconder automação, não registrar teclas continuamente e não acessar contas ou dispositivos sem autorização.

## 5. Notificações e interação

- Notificações devem ser úteis e contextuais, sem interromper desnecessariamente o usuário.
- Eventos urgentes podem usar alerta sonoro; atualizações comuns devem ser discretas e não repetir em voz cada microetapa.
- Enquanto uma tarefa estiver ativa, mostrar o estado, a ação atual e um controle de parada fácil de localizar.
- Erros devem ser explicados em linguagem clara, com o próximo passo seguro quando possível.

## 6. Modelos de IA

- Permitir configurar o provedor/modelo de IA de acordo com as integrações suportadas pelo projeto.
- Um modelo rápido pode atender conversas e tarefas simples; tarefas complexas de planejamento e programação podem usar um modelo mais capaz, quando disponível.
- A seleção deve ser explícita e transparente. Não afirmar que um modelo foi usado quando a configuração não o confirma.
- Segredos e chaves de API devem ser armazenados e tratados com segurança, nunca incluídos em logs ou respostas.

## 7. Compatibilidade e experiência-alvo

- A plataforma-alvo desta etapa é Windows 10 na sessão local do usuário.
- Microfone, dispositivos de saída, foco de janela, teclado, mouse, UIA, abertura de aplicativos, operações de arquivos, síntese de voz e cancelamento precisam ser validados no computador real.
- Ambientes elevados, jogos, conteúdo remoto, interfaces customizadas e aplicativos protegidos podem limitar UIA ou entrada automatizada; comunicar essas restrições.
- A experiência deve permanecer utilizável quando microfone, alto-falante, provedor de IA ou aplicativo-alvo estiver indisponível.

## 8. Quando solicitar teste no computador do usuário

Não solicitar testes manuais a cada commit. Avisar que chegou a hora de testar somente quando existir uma compilação instalável adequada e os seguintes critérios estiverem suficientemente implementados e cobertos por validações automatizadas:

1. Integração Python ↔ React ↔ Rust e fluxo de resposta/resultado funcionando.
2. Execução de tarefas com múltiplas ações, verificação de resultados e recuperação de falhas.
3. Controles de segurança, confirmação, cancelamento e parada imediata funcionando.
4. Voz de saída integrada às respostas, com controles de reprodução e interrupção.
5. Pacote de Windows disponível ou instruções de build reproduzíveis e testadas em CI.

O teste real no Windows 10 deve então seguir um roteiro guiado que cubra instalação/configuração, voz, abertura e alternância de aplicativos, UIA, digitação, mouse, arquivos, tarefa entre aplicativos e cancelamento. CI não equivale a teste no computador do usuário.

## 9. Roadmap mantido

A ordem oficial continua:

1. Integração Python ↔ React ↔ Rust.
2. Execução de tarefas completas.
3. Testes reais no Windows 10.
4. Ajustes finais e versão utilizável 1.0.

Este documento registra requisitos, não declara que eles já foram implementados. Marcar cada critério como concluído somente após implementação e evidência de teste apropriada. A porcentagem geral do projeto não deve aumentar apenas pela criação ou atualização desta documentação.
