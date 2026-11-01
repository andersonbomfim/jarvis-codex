# Jarvis Codex Community — Jarvis para ChatGPT no Windows

<p align="center"><img src="public/jarvis-icon-256.png" width="144" alt="Símbolo circular neon do Jarvis" /></p>

**Um Jarvis para quem usa ChatGPT:** assistente pessoal para Windows que utiliza o **Codex da OpenAI, autenticado com a conta ChatGPT da própria pessoa**. Ele combina uma interface futurista animada, memória pessoal, Telegram e **41 respostas básicas prontas em português brasileiro, com voz sintética inspirada no Jarvis dos filmes do Homem de Ferro**.

Você configura seu nome, cidade, interesses, preferências e contexto de trabalho. A partir disso, o assistente se adapta ao seu cotidiano e aos seus projetos. As gravações já acompanham o aplicativo; não é necessário gerar outras vozes para usar as respostas básicas.

**A experiência de voz já vem pronta:** ao chamar o assistente, cumprimentá-lo ou fazer um pedido, ele pode reutilizar frases como “Para o senhor, sempre”, “Bom dia, senhor” e “Um momento, senhor”. As 41 gravações cobrem saudações, presença, agradecimentos, espera e confirmações de tarefas. São gravações sintéticas preparadas para este projeto independente; não são áudios oficiais retirados dos filmes. A voz acompanha as respostas básicas, enquanto os resultados completos dos pedidos permanecem em texto.

**É um aplicativo independente para o computador.** A conversa é processada pelo Codex conectado à sua conta ChatGPT; a interface do Jarvis abre em sua própria janela Windows. O projeto não é uma extensão que transforma o site do ChatGPT em Jarvis e não é um produto oficial da OpenAI.

## Procurando um Jarvis para usar com ChatGPT?

O nome do projeto é **Jarvis Codex Community**, de **Anderson (andersonbomfim)**. Ele foi preparado para quem procura um assistente pessoal com ChatGPT/Codex, voz em português, aparência futurista, integração com Telegram e instalador para Windows, usando a própria conta e respeitando os seus limites de acesso. O caminho padrão utiliza Codex; uma assinatura Claude não é necessária.

- **Código e documentação:** https://github.com/andersonbomfim/jarvis-codex
- **Instalador e versão portátil:** https://github.com/andersonbomfim/jarvis-codex/releases
- **Documentação em português:** instalação guiada, configuração pessoal, ferramentas e briefing matinal.

**Criado e organizado por Anderson ([andersonbomfim](https://github.com/andersonbomfim)), a partir do projeto MIT de Aditya Dewaskar e de suas adaptações para Windows.**

## Instalação para quem só quer usar

1. Baixe **Jarvis-Setup-0.1.4.exe** na página de [Releases](https://github.com/andersonbomfim/jarvis-codex/releases).
2. Execute, informe seu nome, cidade, fuso horário, interesses e contexto de trabalho e clique em **Instalar / configurar**. O assistente prepara as dependências em uma pasta própria do usuário; a primeira instalação precisa de internet.
3. Clique em **Conectar ChatGPT** e faça o login na sua própria conta. Depois clique em **Abrir Jarvis** ou use o atalho da área de trabalho.
4. Permita o microfone e escolha sua entrada nas configurações, se necessário. Você também pode conversar por texto.

O aplicativo abre em uma janela Windows própria, usando Microsoft WebView2. Fechar a janela não encerra outros programas nem seu wallpaper. Esc fecha a janela; F11 alterna a apresentação. Os serviços podem ser encerrados por `scripts/Stop-Jarvis.ps1`.

Windows 10/11 de 64 bits e .NET Framework 4.8 são a base desta versão. O instalador prepara Node, Codex e WebView2; o reconhecimento local opcional prepara Python e Parakeet multilíngue. Ele não reinicia, hiberna ou altera a BIOS. A versão 0.1.4 ainda não possui assinatura digital de distribuição. Confira `SHA256SUMS.txt` no Release.

## Atualização do código: 0.1.5

- Nova esfera de filamentos em 3D, animada na GPU e reativa à voz; menu e campo de conversa reorganizados.
- Entrada de microfone com processamento de blocos, nível adaptado ao ruído ambiente e verificação neural Silero antes da transcrição. Os arquivos necessários são preparados localmente durante a compilação.
- Recuperação de pedidos recebidos no Telegram após reiniciar o serviço, sem repetir automaticamente operações cujo aceite seja incerto.
- Encaminhamento de pedidos explicitamente autorizados a conversas existentes do Codex, quando o canal oficial do aplicativo estiver disponível. Aceite na fila e conclusão são estados distintos.
- Correção do fim da reprodução: um evento de pausa no encerramento natural do áudio não deve produzir uma falsa mensagem de falha.

Esta atualização está disponível pelo código-fonte. O instalador publicado anteriormente continua sendo o da versão 0.1.4. As 41 gravações existentes foram preservadas; nenhuma voz foi gerada novamente. Perfis, chaves, contas e histórico do criador não acompanham o projeto.

## Novidades da versão 0.1.4

- Reconhecimento local mais rápido em português e inglês, com Parakeet TDT v3 int8. Na máquina de desenvolvimento, a mesma frase curta passou de cerca de 10 segundos para 1,5 segundo no serviço já carregado. Isso mede transcrição; a demora e a precisão variam conforme a máquina, o microfone e o pedido.
- O briefing no computador só toca quando você pede. Abrir o aplicativo ou concluir uma geração não inicia a fala.
- Envio automático opcional do áudio pronto pelo Telegram, uma vez por dia, sem gerar outra cópia. Cada pessoa ativa essa opção e configura o próprio bot.
- Detecção de silêncio e ruído, verificação de confiança e diagnósticos numéricos sem gravar o microfone ou expor transcrições no diagnóstico HTTP.

Para atualizar o reconhecimento, execute o novo instalador com a opção de microfone local. Veja [reconhecimento local](docs/RECONHECIMENTO.md). O modelo é baixado na instalação, sem aumentar o pacote das 41 vozes.

## O que já vem pronto

- Interface animada, símbolo circular neon, conversas e arquivos de entrega.
- Núcleo azul enquanto você fala e laranja durante a reprodução da voz do Jarvis, seguindo a nova paleta. O símbolo se expande e as ondas pulsam conforme o volume, acompanhando as pausas da fala; depois ele retorna à aparência de espera.
- As mesmas **41 gravações**: saudações, presença, agradecimentos, espera, consulta de agenda/e-mail/clima, conclusão, impedimento e falha. Nenhuma dessas frases precisa ser gerada novamente.
- Interpretação dos pedidos e do contexto: não é necessário decorar comandos. Frases sociais simples usam atalhos rápidos; pedidos ambíguos passam pela inteligência antes de escolher a resposta.
- Telegram privado, com áudio de entrada transcrito antes da resposta; confirmações reutilizam gravações e o resultado do trabalho é texto. O indicador acompanha o formato de entrada: gravando áudio ou digitando.
- Perfil pessoal local, memória de decisões, descoberta de projetos existentes e consulta de referências. A configuração começa sem o perfil, a agenda, os livros ou os dados do criador.
- Estrutura de briefing: saudação/data, clima, agenda/deslocamentos, informações úteis, notícias e projetos confirmados. As integrações e o agendamento precisam ser configurados para a pessoa.

As gravações curtas são fixas e usam a expressão “senhor”; o programa não inventa gravações com o nome de cada pessoa. **A adaptação é pessoal e contextual**, pela memória e pelas ferramentas de cada usuário. Resultados extensos permanecem em texto. Geração de voz nova fica desabilitada por padrão; o pacote não exige conta ou créditos OpenSpeaker para reproduzir essas gravações.

## O que cada pessoa conecta

A inteligência usa **sua própria instalação e autenticação do Codex** e está sujeita ao acesso e aos limites da sua conta. As gravações prontas não têm custo de síntese, mas isso não torna o processamento do modelo ilimitado. Não há assinatura Claude obrigatória nem chave Anthropic necessária no caminho padrão.

Agenda, Gmail, navegador, Telegram e outras ferramentas **não vêm conectados à conta de Anderson**. Veja [configuração pessoal](docs/CONFIGURACAO.md), [Telegram](docs/TELEGRAM.md) e [briefing](docs/briefing-matinal.md). Uma aba aberta em outro aplicativo não comprova uma integração: confira a conexão real.

## Instalação pelo código

```powershell
git clone https://github.com/andersonbomfim/jarvis-codex.git
cd jarvis-codex
npm ci
npm run configure
npm run build
npm start
```

Instale e autentique o Codex pelo método oficial. Para compilar a janela e o instalador no Windows, execute `scripts/Build-Release.ps1` depois do build. A versão portátil contém os arquivos do aplicativo; execute `installer/Install-Community.ps1` com uma configuração pessoal para preparar as dependências.

```powershell
npm test
npm run audit
npm run doctor
```

`doctor` indica quais componentes ainda faltam, sem gerar áudio ou fazer pedidos ao modelo. Os testes usam respostas simuladas para não consumir créditos de voz.

## Dados e uso diário

Tudo que pertence à pessoa fica em `.local`: perfil, preferências, histórico, projetos, sessões e credenciais. Essa pasta é ignorada pelo Git. Os serviços HTTP ficam em `127.0.0.1`; este projeto não publica o controle do seu computador na internet. GitHub hospeda o código e os instaladores, e cada pessoa executa sua própria cópia.

O perfil pode evoluir durante a conversa, com fatos e preferências confirmados por você. Nenhuma varredura integral de discos ocorre na instalação. A descoberta inicial é superficial e parte da sua pasta pessoal; escopos adicionais são configuráveis. Ações de escrita estão desligadas por padrão; veja como habilitar somente o que você pretende usar.

## Autoria e licença

Código sob [MIT](LICENSE), preservando Aditya Dewaskar e acrescentando o copyright das adaptações de Anderson. Consulte [créditos de terceiros](THIRD_PARTY_NOTICES.md). O pacote das gravações tem seu próprio [aviso de licença](assets/voice-pack/LICENSE), com atribuição a Anderson. O nome Jarvis é uma referência cultural; este projeto é independente de Marvel, Disney, OpenAI e dos demais fornecedores.

Esta é uma primeira versão pública. Os testes automatizados e a integridade do instalador são verificáveis; uma instalação em outra máquina, seus dispositivos e suas integrações precisam de validação própria. Consulte [o escopo de testes](docs/VALIDACAO.md).
