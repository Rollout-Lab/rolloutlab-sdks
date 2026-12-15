<?php
// Tiny stand-in for the Rollout Lab API, used by TransportTest through `php -S`.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['HTTP_X_ROLLOUTLAB_KEY'] ?? '') !== 'rl_srv_test') {
    http_response_code(401);
    echo '{"error":"unauthorized"}';
    return;
}
if ($path === '/sdk/v1/flags') {
    if (($_SERVER['HTTP_IF_NONE_MATCH'] ?? '') === '"v1"') {
        http_response_code(304);
        return;
    }
    header('ETag: "v1"');
    echo json_encode(['flags' => [['key' => 'on', 'kind' => 'boolean', 'variations' => [['key' => 't', 'value' => true], ['key' => 'f', 'value' => false]],
        'config' => ['enabled' => true, 'offVariation' => 'f', 'fallthrough' => ['variation' => 't'], 'version' => 1]]]]);
    return;
}
if ($path === '/sdk/v1/events') {
    http_response_code(202);
    echo json_encode(['accepted' => count(json_decode(file_get_contents('php://input'), true)['events'])]);
    return;
}
http_response_code(404);
