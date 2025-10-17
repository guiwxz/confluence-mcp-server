// package.json dependencies needed:
// @modelcontextprotocol/sdk, axios, dotenv

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import axios, { AxiosInstance } from 'axios';

import 'dotenv/config';

// Configuração do Confluence
interface ConfluenceConfig {
  baseUrl: string;
  email: string;
  apiToken: string;
  spaceKey?: string;
}

class ConfluenceMCPServer {
  private server: Server;
  private confluenceClient: AxiosInstance;
  private config: ConfluenceConfig;

  constructor(config: ConfluenceConfig) {
    this.config = config;

    // Cria o token de autenticação Basic Auth
    const authToken = Buffer.from(
      `${config.email}:${config.apiToken}`
    ).toString('base64');

    // Cliente HTTP para Confluence API
    this.confluenceClient = axios.create({
      baseURL: `${config.baseUrl}/wiki/rest/api`,
      headers: {
        Authorization: `Basic ${authToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      timeout: 30000,
    });

    // Log para debug (remova em produção)
    console.error(`Confluence MCP Server iniciando...`);
    console.error(`Base URL: ${config.baseUrl}/wiki/rest/api`);
    console.error(`Email: ${config.email}`);
    console.error(`Token presente: ${config.apiToken ? 'Sim' : 'Não'}`);

    // Inicializa servidor MCP
    this.server = new Server(
      {
        name: 'confluence-documentation-server',
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupHandlers();
  }

  private setupHandlers() {
    // Lista as ferramentas disponíveis
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: 'search_confluence',
          description:
            'Busca por conteúdo na documentação do Confluence usando CQL (Confluence Query Language)',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Termo de busca ou CQL query',
              },
              limit: {
                type: 'number',
                description: 'Número máximo de resultados (padrão: 10)',
                default: 10,
              },
            },
            required: ['query'],
          },
        },
        {
          name: 'get_page_content',
          description:
            'Obtém o conteúdo completo de uma página específica do Confluence pelo ID',
          inputSchema: {
            type: 'object',
            properties: {
              pageId: {
                type: 'string',
                description: 'ID da página do Confluence',
              },
            },
            required: ['pageId'],
          },
        },
        {
          name: 'list_spaces',
          description:
            'Lista todos os espaços (spaces) disponíveis no Confluence',
          inputSchema: {
            type: 'object',
            properties: {
              limit: {
                type: 'number',
                description: 'Número máximo de espaços (padrão: 100)',
                default: 100,
              },
            },
          },
        },
        {
          name: 'get_space_pages',
          description: 'Lista todas as páginas de um espaço específico',
          inputSchema: {
            type: 'object',
            properties: {
              spaceKey: {
                type: 'string',
                description: 'Chave do espaço (space key)',
              },
              limit: {
                type: 'number',
                description: 'Número máximo de páginas (padrão: 25)',
                default: 25,
              },
            },
            required: ['spaceKey'],
          },
        },
      ],
    }));

    // Executa as ferramentas
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        console.error(`Executando ferramenta: ${request.params.name}`);
        console.error(`Argumentos:`, JSON.stringify(request.params.arguments));

        switch (request.params.name) {
          case 'search_confluence':
            return await this.searchConfluence(request.params.arguments);
          case 'get_page_content':
            return await this.getPageContent(request.params.arguments);
          case 'list_spaces':
            return await this.listSpaces(request.params.arguments || {});
          case 'get_space_pages':
            return await this.getSpacePages(request.params.arguments);
          default:
            throw new Error(`Ferramenta desconhecida: ${request.params.name}`);
        }
      } catch (error: any) {
        console.error(
          `Erro na ferramenta ${request.params.name}:`,
          error.message
        );
        if (error.response) {
          console.error(`Status: ${error.response.status}`);
          console.error(`Data:`, error.response.data);
        }

        return {
          content: [
            {
              type: 'text',
              text: `Erro: ${error.message}${
                error.response ? ` (Status: ${error.response.status})` : ''
              }`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  private async listSpaces(args: any) {
    const { limit = 100 } = args;

    console.error(`Listando espaços com limite: ${limit}`);

    const response = await this.confluenceClient.get('/space', {
      params: {
        limit,
        type: 'global',
      },
    });

    console.error(`Espaços encontrados: ${response.data.results?.length || 0}`);

    const spaces = response.data.results.map((space: any) => ({
      key: space.key,
      name: space.name,
      type: space.type,
      url: `${this.config.baseUrl}/wiki${space._links.webui}`,
    }));

    return {
      content: [
        {
          type: 'text',
          text: `Encontrados ${spaces.length} espaços:\n\n${JSON.stringify(
            spaces,
            null,
            2
          )}`,
        },
      ],
    };
  }

  private async searchConfluence(args: any) {
    const { query, limit = 10 } = args;

    const cql = `text ~ "${query}"${
      this.config.spaceKey ? ` AND space = ${this.config.spaceKey}` : ''
    }`;

    console.error(`Buscando com CQL: ${cql}`);

    const response = await this.confluenceClient.get('/content/search', {
      params: {
        cql,
        limit,
        expand: 'body.storage,version,space',
      },
    });

    const results = response.data.results.map((page: any) => ({
      id: page.id,
      title: page.title,
      space: page.space.name,
      url: `${this.config.baseUrl}/wiki${page._links.webui}`,
      excerpt: this.stripHtml(page.body?.storage?.value || '').substring(
        0,
        300
      ),
    }));

    return {
      content: [
        {
          type: 'text',
          text: `Encontrados ${results.length} resultados:\n\n${JSON.stringify(
            results,
            null,
            2
          )}`,
        },
      ],
    };
  }

  private async getPageContent(args: any) {
    const { pageId } = args;

    console.error(`Obtendo conteúdo da página: ${pageId}`);

    const response = await this.confluenceClient.get(`/content/${pageId}`, {
      params: {
        expand: 'body.storage,version,space,ancestors',
      },
    });

    const page = response.data;
    const content = this.stripHtml(page.body.storage.value);

    return {
      content: [
        {
          type: 'text',
          text:
            `# ${page.title}\n\n` +
            `**Espaço:** ${page.space.name}\n` +
            `**URL:** ${this.config.baseUrl}/wiki${page._links.webui}\n` +
            `**Última atualização:** ${page.version.when}\n\n` +
            `## Conteúdo\n\n${content}`,
        },
      ],
    };
  }

  private async getSpacePages(args: any) {
    const { spaceKey, limit = 25 } = args;

    console.error(`Listando páginas do espaço: ${spaceKey}`);

    const response = await this.confluenceClient.get('/content', {
      params: {
        spaceKey,
        limit,
        expand: 'version,space',
        type: 'page',
      },
    });

    const pages = response.data.results.map((page: any) => ({
      id: page.id,
      title: page.title,
      url: `${this.config.baseUrl}/wiki${page._links.webui}`,
    }));

    return {
      content: [
        {
          type: 'text',
          text: `Encontradas ${
            pages.length
          } páginas no espaço ${spaceKey}:\n\n${JSON.stringify(
            pages,
            null,
            2
          )}`,
        },
      ],
    };
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<style[^>]*>.*?<\/style>/gi, '')
      .replace(/<script[^>]*>.*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async start() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error('Servidor MCP do Confluence iniciado com sucesso!');
  }
}

// Validação de configuração
function validateConfig(): ConfluenceConfig {
  const config = {
    baseUrl: process.env.CONFLUENCE_BASE_URL || '',
    email: process.env.CONFLUENCE_EMAIL || '',
    apiToken: process.env.CONFLUENCE_API_TOKEN || '',
    spaceKey: process.env.CONFLUENCE_SPACE_KEY || 'DOCS',
  };

  if (!config.baseUrl) {
    throw new Error('CONFLUENCE_BASE_URL não configurada!');
  }
  if (!config.email) {
    throw new Error('CONFLUENCE_EMAIL não configurado!');
  }
  if (!config.apiToken) {
    throw new Error('CONFLUENCE_API_TOKEN não configurado!');
  }

  // Remove trailing slash da URL
  config.baseUrl = config.baseUrl.replace(/\/$/, '');

  return config;
}

// Inicia o servidor
try {
  const config = validateConfig();
  const server = new ConfluenceMCPServer(config);
  server.start().catch((error) => {
    console.error('Erro ao iniciar servidor:', error);
    process.exit(1);
  });
} catch (error: any) {
  console.error('Erro de configuração:', error.message);
  process.exit(1);
}
