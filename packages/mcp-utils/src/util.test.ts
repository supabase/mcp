import { describe, expect, test } from 'vitest';
import { matchUriTemplate } from './util.js';

describe('matchUriTemplate', () => {
  test('should match a URI template and extract parameters', () => {
    const uri = 'http://example.com/users/123';
    const templates = ['http://example.com/users/{userId}'];

    const result = matchUriTemplate(uri, templates);

    expect(result).toEqual({
      uri: 'http://example.com/users/{userId}',
      params: { userId: '123' },
    });
  });

  test('should return undefined if no template matches', () => {
    const uri = 'http://example.com/users/123';
    const templates = ['http://example.com/posts/{postId}'];

    const result = matchUriTemplate(uri, templates);

    expect(result).toBeUndefined();
  });

  test('should match the correct template when multiple templates are provided', () => {
    const uri = 'http://example.com/posts/456/comments/789';
    const templates = [
      'http://example.com/users/{userId}',
      'http://example.com/posts/{postId}/comments/{commentId}',
    ];

    const result = matchUriTemplate(uri, templates);

    expect(result).toEqual({
      uri: 'http://example.com/posts/{postId}/comments/{commentId}',
      params: { postId: '456', commentId: '789' },
    });
  });

  test('should handle templates with multiple parameters', () => {
    const uri = 'http://example.com/users/123/orders/456';
    const templates = ['http://example.com/users/{userId}/orders/{orderId}'];

    const result = matchUriTemplate(uri, templates);

    expect(result).toEqual({
      uri: 'http://example.com/users/{userId}/orders/{orderId}',
      params: { userId: '123', orderId: '456' },
    });
  });

  test('should return undefined if the URI segments do not match the template segments', () => {
    const uri = 'http://example.com/users/123/orders';
    const templates = ['http://example.com/users/{userId}/orders/{orderId}'];

    const result = matchUriTemplate(uri, templates);

    expect(result).toBeUndefined();
  });

  test('should return undefined when the host does not match', () => {
    const uri = 'http://evil.example/users/123';
    const templates = ['http://example.com/users/{userId}'];

    expect(matchUriTemplate(uri, templates)).toBeUndefined();
  });

  test('should return undefined when the port does not match', () => {
    const uri = 'http://example.com:8080/users/123';
    const templates = ['http://example.com/users/{userId}'];

    expect(matchUriTemplate(uri, templates)).toBeUndefined();
  });

  test('should return undefined when userinfo does not match', () => {
    const templates = ['http://example.com/users/{userId}'];

    expect(
      matchUriTemplate('http://user@example.com/users/123', templates)
    ).toBeUndefined();
    expect(
      matchUriTemplate('http://:secret@example.com/users/123', templates)
    ).toBeUndefined();
  });

  test('should select the template with matching scheme and host when paths match', () => {
    const uri = 'https://example.com/users/123';
    const templates = [
      'http://example.com/users/{userId}',
      'https://example.com/users/{userId}',
    ];

    expect(matchUriTemplate(uri, templates)).toEqual({
      uri: 'https://example.com/users/{userId}',
      params: { userId: '123' },
    });
  });

  test('should enforce scheme and host for custom-scheme URI templates', () => {
    const templates = ['supabase://projects/{projectId}'];

    expect(matchUriTemplate('other://projects/123', templates)).toBeUndefined();
    expect(matchUriTemplate('supabase://other/123', templates)).toBeUndefined();
  });

  test('should support a template parameter in a custom-scheme host while enforcing scheme and port', () => {
    const templates = ['test://{id}'];

    expect(matchUriTemplate('test://123', templates)).toEqual({
      uri: 'test://{id}',
      params: { id: '123' },
    });
    expect(matchUriTemplate('test://123:8080', templates)).toBeUndefined();
    expect(matchUriTemplate('test:///a', ['test://{id}/a'])).toBeUndefined();
    expect(matchUriTemplate('test://123:8080', ['test://{id}:8080'])).toEqual({
      uri: 'test://{id}:8080',
      params: { id: '123' },
    });
    expect(
      matchUriTemplate('test://anything', ['test://%7Bid%7D'])
    ).toBeUndefined();
  });
});
