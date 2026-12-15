<?php

declare(strict_types=1);

namespace RolloutLab;

/** How the client evaluates flags. */
enum Mode: string
{
    /** Download the ruleset and evaluate in-process. Needs a server key (`rl_srv_…`). The usual choice in PHP. */
    case Local = 'local';

    /** Ask the API to evaluate for the current context. Rules never leave the server. Works with client keys. */
    case Remote = 'remote';
}
